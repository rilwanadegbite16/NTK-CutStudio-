import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Captions,
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  Diamond,
  Eraser,
  Eye,
  EyeOff,
  Folder,
  Gauge,
  Grid,
  Keyboard,
  Link2,
  List,
  Lock,
  Magnet,
  MapPin,
  Mic,
  MousePointer2,
  MoveHorizontal,
  Pause,
  Play,
  Plus,
  Scissors,
  Search,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
  Volume2,
  VolumeX,
  Wand2,
  X,
} from 'lucide-react';
import { SilenceRegion } from '../core/adapters';
import { ClipAttributeSnapshot, EditCommand } from '../core/commandStore';
import {
  AspectRatioPreset,
  ClipMaskSettings,
  MediaReference,
  OtioClip,
  OtioTimeline,
  PreviewResolution,
  SafeZonePreset,
  computeEffectiveClipParams,
  findClipById,
  getTimelineDuration,
  getTimelineTracks,
  getTrackLayout,
} from '../core/otioSchema';
import { SHORTCUT_PROFILES, ShortcutProfileId } from '../core/presetRegistry';
import { rationalTime, toTimecode } from '../core/rationalTime';
import { aiAccelerator } from '../engine/aiAccelerator';
import { getMediaThumbnailDataUrl, renderMediaFrameToCanvas } from '../engine/syntheticFootage';
import { AudioMixer } from './AudioMixer';
import { BezierCurveGraph } from './BezierCurveGraph';
import { PresetBrowserTab, PresetEffectsStudio } from './PresetEffectsStudio';
import { ProgramMonitor } from './ProgramMonitor';
import { TextStyleEditor } from './TextStyleEditor';
import { VideoScopes } from './VideoScopes';
import { WatermarkRemoverPanel } from './WatermarkRemoverPanel';

export type ProEditTool =
  | 'select'
  | 'blade'
  | 'ripple'
  | 'roll'
  | 'slip'
  | 'slide'
  | 'rate';

type InspectorTab = 'video' | 'audio' | 'effects' | 'metadata' | 'ai';

interface ProWorkspaceProps {
  timeline: OtioTimeline;
  playheadFrame: number;
  isPlaying: boolean;
  selectedClipId: string | null;
  copiedAttributes: ClipAttributeSnapshot | null;
  onCopyAttributes: (clip: OtioClip) => void;
  activeTool: ProEditTool;
  onChangeTool: (tool: ProEditTool) => void;
  onSelectClip: (clipId: string | null) => void;
  onSeekFrame: (frame: number) => void;
  onTogglePlay: () => void;
  onDispatch: (cmd: EditCommand) => boolean | void;
  onImportFiles: (files: FileList | null) => void;
  onOpenOtioModal: () => void;
}

const BIN_FOLDERS = [
  'Master',
  'Footage',
  'Audio',
  'Graphics',
  'B-Roll',
  'AI_Assets',
  'Timelines',
  'AI_Proxies',
];

export const ProWorkspace: React.FC<ProWorkspaceProps> = ({
  timeline,
  playheadFrame,
  isPlaying,
  selectedClipId,
  copiedAttributes,
  onCopyAttributes,
  activeTool,
  onChangeTool,
  onSelectClip,
  onSeekFrame,
  onTogglePlay,
  onDispatch,
  onImportFiles,
  onOpenOtioModal,
}) => {
  const [binSearch, setBinSearch] = useState('');
  const [selectedFolder, setSelectedFolder] = useState('Master');
  const [binView, setBinView] = useState<'list' | 'grid'>('list');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('video');
  const [effectsInitialTab, setEffectsInitialTab] = useState<PresetBrowserTab | undefined>(undefined);
  const [sourceMediaId, setSourceMediaId] = useState<string>(
    timeline.metadata['cutcraft.mediaBin'][1]?.id ||
      timeline.metadata['cutcraft.mediaBin'][0]?.id ||
      ''
  );
  const [sourceFrame, setSourceFrame] = useState<number>(45);
  const [zoomPxPerSec, setZoomPxPerSec] = useState<number>(42);
  const [scopePixels, setScopePixels] = useState<Uint8ClampedArray | null>(null);
  const [toolFeedback, setToolFeedback] = useState<string | null>(null);
  const [silenceThresholdDb, setSilenceThresholdDb] = useState<number>(-26);
  const [detectedSilences, setDetectedSilences] = useState<SilenceRegion[]>([]);
  const [showKeymapSheet, setShowKeymapSheet] = useState(false);

  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rulerRef = useRef<HTMLDivElement | null>(null);

  const settings = timeline.metadata['cutcraft.settings'];
  const fps = settings.fps;
  const tracks = getTimelineTracks(timeline);
  const totalDuration = getTimelineDuration(timeline);
  const totalSeconds = Math.max(24, Math.ceil(totalDuration.value / fps) + 4);
  const timelineWidthPx = Math.max(760, totalSeconds * zoomPxPerSec);

  const mediaBin = timeline.metadata['cutcraft.mediaBin'];
  const sourceMedia: MediaReference | undefined =
    mediaBin.find((m) => m.id === sourceMediaId) || mediaBin[0];

  // Render Source Monitor preview on-demand
  useEffect(() => {
    const canvas = sourceCanvasRef.current;
    if (!canvas || !sourceMedia) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const src = renderMediaFrameToCanvas(
      sourceMedia,
      sourceFrame / Math.max(1, sourceMedia.fps),
      480,
      270,
      settings.useProxies
    );
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  }, [sourceMedia, sourceFrame, settings.useProxies]);

  const filteredBin = useMemo(() => {
    return mediaBin.filter((m) => {
      const folderMatch =
        selectedFolder === 'Master' ||
        selectedFolder === 'Timelines' ||
        (selectedFolder === 'AI_Proxies' ? Boolean(m.proxy_url) : m.binFolder === selectedFolder);
      const queryMatch =
        binSearch.trim() === '' ||
        m.name.toLowerCase().includes(binSearch.trim().toLowerCase());
      return folderMatch && queryMatch;
    });
  }, [mediaBin, selectedFolder, binSearch]);

  const selectedClipEntry = useMemo(() => {
    if (selectedClipId) {
      const found = findClipById(timeline, selectedClipId);
      if (found) return found;
    }
    const v1 = tracks.find((t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V1');
    if (v1) {
      const first = v1.children.find((c): c is OtioClip => c.OTIO_SCHEMA === 'Clip.2');
      if (first) return findClipById(timeline, first.id);
    }
    return null;
  }, [selectedClipId, timeline, tracks]);

  const activeClip = selectedClipEntry?.clip || null;
  const activeClipPro = activeClip?.metadata['cutcraft.pro'] || null;
  const activeClipEff = activeClip
    ? computeEffectiveClipParams(
        activeClip,
        Math.max(0, playheadFrame - (selectedClipEntry?.startFrame || 0))
      )
    : null;

  const handleInsertSourceToTimeline = () => {
    if (!sourceMedia) return;
    const targetTrack =
      sourceMedia.media_kind === 'audio'
        ? tracks.find((t) => t.kind === 'Audio' && t.metadata['cutcraft.track'].targetPatched) ||
          tracks.find((t) => t.kind === 'Audio')
        : tracks.find((t) => t.kind === 'Video' && t.metadata['cutcraft.track'].targetPatched) ||
          tracks.find((t) => t.kind === 'Video');
    if (!targetTrack) return;
    onDispatch({
      type: 'ADD_CLIP',
      trackId: targetTrack.id,
      media: sourceMedia,
      insertAtFrame: playheadFrame,
    });
    setToolFeedback(`Inserted ${sourceMedia.name} onto ${targetTrack.metadata['cutcraft.track'].code}`);
  };

  const handleClipInteraction = (
    e: React.MouseEvent<HTMLDivElement>,
    trackId: string,
    clip: OtioClip,
    clipStartFrame: number,
    clipDurationFrames: number,
    trackClips: OtioClip[]
  ) => {
    e.stopPropagation();
    onSelectClip(clip.id);

    const rect = e.currentTarget.getBoundingClientRect();
    const clickRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const clickedFrame = clipStartFrame + Math.round(clickRatio * clipDurationFrames);

    if (activeTool === 'blade') {
      const ok = onDispatch({
        type: 'SPLIT_CLIP',
        trackId,
        clipId: clip.id,
        splitFrame: clickedFrame,
      });
      void ok;
      setToolFeedback(`Blade cut ${clip.name} at ${toTimecode(rationalTime(clickedFrame, fps), true)}`);
    } else if (activeTool === 'ripple') {
      const edge = clickRatio < 0.5 ? 'in' : 'out';
      onDispatch({
        type: 'RIPPLE_TRIM',
        trackId,
        clipId: clip.id,
        edge,
        deltaFrames: edge === 'in' ? 15 : -15,
        enforceSyncLock: true,
      });
      setToolFeedback(`Ripple trimmed ${edge}-point of ${clip.name} (Sync-Locked)`);
    } else if (activeTool === 'roll') {
      const idx = trackClips.findIndex((c) => c.id === clip.id);
      const rightNeighbor = idx >= 0 ? trackClips[idx + 1] : undefined;
      if (rightNeighbor) {
        onDispatch({
          type: 'ROLL_EDIT',
          trackId,
          leftClipId: clip.id,
          rightClipId: rightNeighbor.id,
          deltaFrames: clickRatio < 0.5 ? -15 : 15,
        });
        setToolFeedback(`Rolled edit point between ${clip.name} & ${rightNeighbor.name}`);
      } else {
        setToolFeedback('Roll Trim requires an adjacent clip on the same track.');
      }
    } else if (activeTool === 'slip') {
      onDispatch({
        type: 'SLIP_CLIP',
        trackId,
        clipId: clip.id,
        deltaFrames: clickRatio < 0.5 ? -15 : 15,
      });
      setToolFeedback(`Slipped source media window on ${clip.name} (${clickRatio < 0.5 ? '-15f' : '+15f'})`);
    } else if (activeTool === 'slide') {
      onDispatch({
        type: 'SLIDE_CLIP',
        trackId,
        clipId: clip.id,
        deltaFrames: clickRatio < 0.5 ? -15 : 15,
      });
      setToolFeedback(`Slid ${clip.name} along track (${clickRatio < 0.5 ? '-15f' : '+15f'})`);
    } else if (activeTool === 'rate') {
      const nextDur = Math.max(
        30,
        Math.round(clipDurationFrames * (clickRatio < 0.5 ? 0.85 : 1.15))
      );
      onDispatch({
        type: 'RATE_STRETCH',
        trackId,
        clipId: clip.id,
        newDurationFrames: nextDur,
      });
      setToolFeedback(`Rate-stretched ${clip.name} to ${nextDur} frames`);
    }
  };

  const handleRulerPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = rulerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, e.clientX - rect.left);
    let frame = Math.round((x / zoomPxPerSec) * fps);
    if (settings.snapEnabled) {
      const snapThreshold = Math.max(4, Math.round(fps * 0.2));
      for (const mk of timeline.metadata['cutcraft.markers']) {
        const mf = mk.marked_range.start_time.value;
        if (Math.abs(frame - mf) <= snapThreshold) {
          frame = mf;
          break;
        }
      }
    }
    onSeekFrame(Math.max(0, Math.min(totalDuration.value + fps * 2, frame)));
  };

  const playheadPx = (playheadFrame / fps) * zoomPxPerSec;

  const shortcutProfileId = (timeline.metadata['ntkcutstudio.shortcutProfile'] ||
    'default') as ShortcutProfileId;
  const activeShortcutProfile = SHORTCUT_PROFILES[shortcutProfileId] || SHORTCUT_PROFILES.default;
  const activeBindings = activeShortcutProfile.bindings;

  const EDIT_TOOLS: Array<{
    id: ProEditTool;
    label: string;
    shortcut: string;
    icon: React.FC<{ className?: string }>;
  }> = [
    { id: 'select', label: 'Select', shortcut: activeBindings.selectTool, icon: MousePointer2 },
    { id: 'blade', label: 'Blade', shortcut: activeBindings.bladeTool, icon: Scissors },
    { id: 'ripple', label: 'Ripple Trim', shortcut: activeBindings.rippleTool, icon: MoveHorizontal },
    { id: 'roll', label: 'Roll Trim', shortcut: activeBindings.rollTool, icon: ArrowLeftRight },
    { id: 'slip', label: 'Slip Tool', shortcut: activeBindings.slipTool, icon: SlidersHorizontal },
    { id: 'slide', label: 'Slide Tool', shortcut: activeBindings.slideTool, icon: CornerDownRight },
    { id: 'rate', label: 'Rate Stretch', shortcut: activeBindings.rateTool, icon: Gauge },
  ];

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-[#12141a] text-[#e2e6f0] overflow-hidden">
      {/* UPPER 5-PANE PRO WORKSPACE (matching Reference 2) */}
      <div className="flex flex-1 min-h-0 border-b border-[#262b38] overflow-hidden">
        {/* Pane 1: Media & Project Bin */}
        <aside className="w-[215px] xl:w-[235px] shrink-0 bg-[#171a22] border-r border-[#262b38] flex flex-col min-h-0">
          <div className="px-2.5 py-1.5 border-b border-[#252a36] bg-[#1a1e28] flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[#d2d7e3]">Media &amp; Project Bin</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="List view"
                onClick={() => setBinView('list')}
                className={`p-1 rounded ${binView === 'list' ? 'bg-[#2a3040] text-white' : 'text-[#848ea3]'}`}
              >
                <List className="w-3 h-3" />
              </button>
              <button
                type="button"
                aria-label="Grid view"
                onClick={() => setBinView('grid')}
                className={`p-1 rounded ${binView === 'grid' ? 'bg-[#2a3040] text-white' : 'text-[#848ea3]'}`}
              >
                <Grid className="w-3 h-3" />
              </button>
            </div>
          </div>

          {/* Search & Import */}
          <div className="p-2 border-b border-[#232834] flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="w-3 h-3 text-[#7a8499] absolute left-2 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                aria-label="Search media bin"
                placeholder="Search"
                value={binSearch}
                onChange={(e) => setBinSearch(e.target.value)}
                className="w-full rounded bg-[#101319] border border-[#2a303f] pl-6 pr-2 py-1 text-[11px] text-white placeholder-[#6f788c] focus:outline-none focus:border-blue-500"
              />
            </div>
            <label
              title="Import local media"
              className="p-1.5 rounded bg-[#252b38] hover:bg-[#31394a] text-[#d6dce8] cursor-pointer"
            >
              <Upload className="w-3 h-3" />
              <input
                type="file"
                accept="video/*,audio/*,image/*"
                multiple
                onChange={(e) => onImportFiles(e.target.files)}
                className="hidden"
                aria-label="Import media into Pro Bin"
              />
            </label>
          </div>

          {/* Folder Tree */}
          <div className="px-1.5 py-1.5 border-b border-[#232834] max-h-[145px] overflow-y-auto space-y-0.5">
            {BIN_FOLDERS.map((folder) => {
              const active = selectedFolder === folder;
              return (
                <button
                  key={folder}
                  type="button"
                  onClick={() => setSelectedFolder(folder)}
                  className={`w-full flex items-center gap-1.5 px-2 py-1 rounded text-[11px] text-left transition-colors ${
                    active
                      ? 'bg-[#263148] text-white font-medium'
                      : 'text-[#9aa3b8] hover:bg-[#202430] hover:text-white'
                  }`}
                >
                  {active ? (
                    <ChevronDown className="w-3 h-3 text-blue-400 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3 h-3 text-[#6d768a] shrink-0" />
                  )}
                  <Folder className="w-3.5 h-3.5 text-[#7ca2db] shrink-0" />
                  <span className="truncate">{folder}</span>
                </button>
              );
            })}
          </div>

          {/* Media Items */}
          <div className="flex-1 overflow-y-auto p-2 min-h-0">
            {binView === 'grid' ? (
              <div className="grid grid-cols-2 gap-1.5">
                {filteredBin.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSourceMediaId(m.id)}
                    onDoubleClick={handleInsertSourceToTimeline}
                    className={`rounded overflow-hidden border text-left ${
                      sourceMedia?.id === m.id
                        ? 'border-blue-500 ring-1 ring-blue-500/40'
                        : 'border-[#2a303f] hover:border-[#434c62]'
                    }`}
                  >
                    <img
                      src={getMediaThumbnailDataUrl(m)}
                      alt={m.name}
                      referrerPolicy="no-referrer"
                      className="w-full aspect-video object-cover bg-[#0e1015]"
                    />
                    <div className="px-1.5 py-1 bg-[#1b1f29] text-[10px] text-[#cfd5e2] truncate">
                      {m.name}
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <div className="space-y-1">
                {filteredBin.map((m) => (
                  <div
                    key={m.id}
                    className={`flex items-center justify-between gap-1 rounded px-2 py-1 text-[11px] cursor-pointer ${
                      sourceMedia?.id === m.id
                        ? 'bg-[#253147] text-white'
                        : 'text-[#aeb6c8] hover:bg-[#1e222d]'
                    }`}
                    onClick={() => setSourceMediaId(m.id)}
                  >
                    <span className="truncate flex-1">{m.name}</span>
                    <button
                      type="button"
                      aria-label={`Insert ${m.name} to timeline`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSourceMediaId(m.id);
                        const target =
                          m.media_kind === 'audio'
                            ? tracks.find((t) => t.kind === 'Audio')
                            : tracks.find((t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V1');
                        if (target) {
                          onDispatch({
                            type: 'ADD_CLIP',
                            trackId: target.id,
                            media: m,
                            insertAtFrame: playheadFrame,
                          });
                        }
                      }}
                      className="p-0.5 rounded hover:bg-blue-600 hover:text-white text-[#7f89a0]"
                      title="Insert at playhead"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>

        {/* Pane 2: Source Monitor */}
        <section className="flex-1 min-w-[210px] bg-[#14171e] border-r border-[#262b38] flex flex-col min-h-0">
          <div className="px-2.5 py-1.5 border-b border-[#252a36] bg-[#181b22] flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[#d2d7e3]">Source Monitor</span>
            <span className="text-[10px] font-mono-tabular text-[#8e98ad] truncate ml-2">
              {sourceMedia ? `${sourceMedia.name} (${toTimecode(rationalTime(sourceFrame, fps))})` : 'No Source'}
            </span>
          </div>

          <div className="flex-1 flex items-center justify-center p-2.5 min-h-0 bg-[#0d0f14]">
            <div className="w-full max-h-full aspect-video bg-[#08090c] border border-[#262c3a] overflow-hidden">
              <canvas
                ref={sourceCanvasRef}
                width={480}
                height={270}
                className="w-full h-full block object-contain"
              />
            </div>
          </div>

          <div className="px-2.5 py-1.5 border-t border-[#252a36] bg-[#181b22] space-y-1.5 shrink-0">
            <input
              type="range"
              aria-label="Source monitor scrub"
              min={0}
              max={Math.max(30, sourceMedia?.available_range.duration.value || 300)}
              value={sourceFrame}
              onChange={(e) => setSourceFrame(Number(e.target.value))}
              className="nle-slider w-full"
            />
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Source step back"
                  onClick={() => setSourceFrame((f) => Math.max(0, f - 10))}
                  className="p-1 rounded hover:bg-[#272d3b] text-[#b4bdd1]"
                >
                  <SkipBack className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Source step forward"
                  onClick={() => setSourceFrame((f) => f + 10)}
                  className="p-1 rounded hover:bg-[#272d3b] text-[#b4bdd1]"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                </button>
              </div>
              <button
                type="button"
                onClick={handleInsertSourceToTimeline}
                className="px-2.5 py-1 rounded bg-[#273248] hover:bg-blue-600 text-[10px] font-semibold text-white transition-colors whitespace-nowrap"
              >
                Insert to Timeline
              </button>
            </div>
          </div>
        </section>

        {/* Pane 3: Program Monitor */}
        <section className="flex-[1.25] min-w-[260px] bg-[#14171e] border-r border-[#262b38] flex flex-col min-h-0">
          <div className="px-2.5 py-1.5 border-b border-[#252a36] bg-[#181b22] flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[#d2d7e3] whitespace-nowrap">
              Program Monitor
            </span>
            <span className="text-[10px] font-mono-tabular text-[#8f99ae] truncate">
              {timeline.tracks.name} ({toTimecode(rationalTime(playheadFrame, fps))})
            </span>
          </div>

          <div className="flex-1 min-h-0 p-2.5 bg-[#0d0f14] flex items-center justify-center overflow-hidden">
            <ProgramMonitor
              timeline={timeline}
              playheadFrame={playheadFrame}
              selectedClipId={activeClip?.id || null}
              showTransformOverlay={false}
              onScopePixels={setScopePixels}
              onUpdateWatermarkRegion={(clipId, regionId, patch) =>
                onDispatch({ type: 'UPDATE_WATERMARK_REMOVAL', clipId, regionId, patch })
              }
              onImportFiles={onImportFiles}
            />
          </div>

          {/* Program Transport + Preview Resolution (1/4, 1/2, Full) + Proxy Toggle */}
          <div className="px-2.5 py-1.5 border-t border-[#252a36] bg-[#181b22] space-y-1.5 shrink-0">
            <input
              type="range"
              aria-label="Program monitor playhead scrub"
              min={0}
              max={Math.max(1, totalDuration.value)}
              value={playheadFrame}
              onChange={(e) => onSeekFrame(Number(e.target.value))}
              className="nle-slider w-full"
            />
            <div className="flex items-center justify-between gap-2">
              {/* Preview Resolution Scaling */}
              <div className="flex items-center gap-1">
                {(['1/4', '1/2', 'Full'] as PreviewResolution[]).map((res) => (
                  <button
                    key={res}
                    type="button"
                    onClick={() =>
                      onDispatch({ type: 'UPDATE_SETTINGS', patch: { previewResolution: res } })
                    }
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono-tabular font-semibold transition-colors ${
                      settings.previewResolution === res
                        ? 'bg-[#364159] text-white'
                        : 'bg-[#202430] text-[#8d96aa] hover:text-white'
                    }`}
                  >
                    {res}
                  </button>
                ))}
              </div>

              {/* Transport */}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Step back 5 frames"
                  onClick={() => onSeekFrame(Math.max(0, playheadFrame - 5))}
                  className="p-1 rounded hover:bg-[#272d3b] text-[#b4bdd1]"
                >
                  <SkipBack className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label={isPlaying ? 'Pause program' : 'Play program'}
                  onClick={onTogglePlay}
                  className="p-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white"
                >
                  {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  aria-label="Step forward 5 frames"
                  onClick={() => onSeekFrame(Math.min(totalDuration.value, playheadFrame + 5))}
                  className="p-1 rounded hover:bg-[#272d3b] text-[#b4bdd1]"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Safe-Zone Guide Selector + Proxy Mode Toggle */}
              <div className="flex items-center gap-1">
                <select
                  aria-label="Safe Zone Overlay"
                  value={settings.safeZoneOverlay || 'none'}
                  onChange={(e) =>
                    onDispatch({
                      type: 'UPDATE_SETTINGS',
                      patch: { safeZoneOverlay: e.target.value as SafeZonePreset },
                    })
                  }
                  title="Social & Broadcast Safe-Zone Guides"
                  className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border transition-colors bg-[#202430] ${
                    settings.safeZoneOverlay && settings.safeZoneOverlay !== 'none'
                      ? 'border-cyan-400/60 text-cyan-200'
                      : 'border-[#2e3445] text-[#9aa3b8]'
                  }`}
                >
                  <option value="none">Safe: Off</option>
                  <option value="9:16">Safe: 9:16</option>
                  <option value="4:5">Safe: 4:5</option>
                  <option value="1:1">Safe: 1:1</option>
                  <option value="16:9">Safe: 16:9</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    onDispatch({
                      type: 'UPDATE_SETTINGS',
                      patch: { useProxies: !settings.useProxies },
                    })
                  }
                  title="Switch between fast Proxy media for editing and Full-Resolution source (Export always uses Full-Res)"
                  className={`px-2 py-0.5 rounded text-[10px] font-semibold border transition-colors whitespace-nowrap ${
                    settings.useProxies
                      ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                      : 'bg-[#202430] border-[#2e3445] text-[#9aa3b8] hover:text-white'
                  }`}
                >
                  {settings.useProxies ? 'Proxy ON' : 'Proxy OFF'}
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Pane 4: Live Video Scopes */}
        <div className="w-[195px] xl:w-[225px] shrink-0 hidden lg:block">
          <VideoScopes pixels={scopePixels} />
        </div>

        {/* Pane 5: Pro Inspector (Video / Audio / Effects / Metadata / AI) */}
        <aside className="w-[265px] xl:w-[285px] shrink-0 bg-[#171a22] flex flex-col min-h-0">
          <div className="px-2.5 py-1.5 border-b border-[#252a36] bg-[#1a1e28] flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[#d2d7e3]">Inspector</span>
            {activeClip && (
              <span className="text-[10px] text-[#8d96aa] truncate max-w-[140px]">
                {activeClip.name}
              </span>
            )}
          </div>

          {/* Inspector Tabs */}
          <div className="flex items-center border-b border-[#252a36] px-1.5 bg-[#151820] shrink-0">
            {(
              [
                { id: 'video', label: 'Video' },
                { id: 'audio', label: 'Audio' },
                { id: 'effects', label: 'Effects' },
                { id: 'metadata', label: 'Metadata' },
                { id: 'ai', label: 'AI' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setInspectorTab(t.id)}
                className={`px-2 py-1.5 text-[11px] font-medium border-b-2 transition-colors whitespace-nowrap ${
                  inspectorTab === t.id
                    ? 'border-blue-500 text-white'
                    : 'border-transparent text-[#858fa3] hover:text-white'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-2 min-h-0 text-xs">
            {inspectorTab === 'video' && activeClip && activeClipPro && activeClipEff && (
              <>
                {activeClipPro.textOverlay && (
                  <div className="pb-2 border-b border-[#252a36]">
                    <TextStyleEditor clip={activeClip} onDispatch={onDispatch} compact />
                  </div>
                )}
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-[#cfd5e2]">Transform</div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <label className="flex flex-col gap-0.5 text-[10px] text-[#8d96aa]">
                      <span>Position X</span>
                      <input
                        type="number"
                        step={0.05}
                        value={activeClipPro.transform.positionX}
                        onChange={(e) =>
                          onDispatch({
                            type: 'UPDATE_PRO_CLIP',
                            clipId: activeClip.id,
                            transform: { positionX: parseFloat(e.target.value) || 0 },
                          })
                        }
                        className="rounded bg-[#101319] border border-[#2b3140] px-1.5 py-0.5 font-mono-tabular text-[11px] text-white"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-[10px] text-[#8d96aa]">
                      <span>Position Y</span>
                      <input
                        type="number"
                        step={0.05}
                        value={activeClipPro.transform.positionY}
                        onChange={(e) =>
                          onDispatch({
                            type: 'UPDATE_PRO_CLIP',
                            clipId: activeClip.id,
                            transform: { positionY: parseFloat(e.target.value) || 0 },
                          })
                        }
                        className="rounded bg-[#101319] border border-[#2b3140] px-1.5 py-0.5 font-mono-tabular text-[11px] text-white"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-[10px] text-[#8d96aa]">
                      <span>Scale X/Y</span>
                      <input
                        type="number"
                        step={0.05}
                        min={0.2}
                        max={3}
                        value={activeClipPro.transform.scaleX}
                        onChange={(e) => {
                          const s = parseFloat(e.target.value) || 1;
                          onDispatch({
                            type: 'UPDATE_PRO_CLIP',
                            clipId: activeClip.id,
                            transform: { scaleX: s, scaleY: s },
                          });
                        }}
                        className="rounded bg-[#101319] border border-[#2b3140] px-1.5 py-0.5 font-mono-tabular text-[11px] text-white"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-[10px] text-[#8d96aa]">
                      <span>Rotation (°)</span>
                      <input
                        type="number"
                        step={1}
                        value={activeClipPro.transform.rotation}
                        onChange={(e) =>
                          onDispatch({
                            type: 'UPDATE_PRO_CLIP',
                            clipId: activeClip.id,
                            transform: { rotation: parseFloat(e.target.value) || 0 },
                          })
                        }
                        className="rounded bg-[#101319] border border-[#2b3140] px-1.5 py-0.5 font-mono-tabular text-[11px] text-white"
                      />
                    </label>
                  </div>

                  {/* Opacity */}
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-[#a4adc0] w-14 shrink-0">Opacity</span>
                    <input
                      type="range"
                      aria-label="Pro Clip Opacity"
                      min={0}
                      max={1}
                      step={0.02}
                      value={activeClipPro.transform.opacity}
                      onChange={(e) =>
                        onDispatch({
                          type: 'UPDATE_PRO_CLIP',
                          clipId: activeClip.id,
                          transform: { opacity: parseFloat(e.target.value) },
                        })
                      }
                      className="nle-slider flex-1"
                    />
                    <span className="font-mono-tabular text-[10px] text-white w-8 text-right">
                      {Math.round(activeClipPro.transform.opacity * 100)}%
                    </span>
                  </div>
                </div>

                {/* AI Auto-Enhance Toggle (matching Reference 2) */}
                <div className="flex items-center justify-between py-1.5 border-y border-[#252a36]">
                  <span className="text-[11px] font-medium text-[#d2d7e3]">AI Auto-Enhance</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={activeClipPro.color.aiAutoEnhance}
                    aria-label="Toggle AI Auto-Enhance"
                    onClick={() =>
                      onDispatch({
                        type: 'UPDATE_PRO_CLIP',
                        clipId: activeClip.id,
                        color: { aiAutoEnhance: !activeClipPro.color.aiAutoEnhance },
                      })
                    }
                    className={`w-8 h-4 rounded-full p-0.5 transition-colors ${
                      activeClipPro.color.aiAutoEnhance ? 'bg-blue-600' : 'bg-[#2a303f]'
                    }`}
                  >
                    <div
                      className={`w-3 h-3 rounded-full bg-white transition-transform ${
                        activeClipPro.color.aiAutoEnhance ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {/* Color Grade Sliders */}
                <div className="space-y-1">
                  <div className="text-[11px] font-semibold text-[#cfd5e2]">Color</div>
                  {(
                    [
                      { key: 'exposure', label: 'Exposure', min: -1, max: 1, step: 0.05 },
                      { key: 'contrast', label: 'Contrast', min: 0.5, max: 1.8, step: 0.05 },
                      { key: 'saturation', label: 'Saturate', min: 0, max: 2, step: 0.05 },
                      { key: 'temperature', label: 'Temp', min: -1, max: 1, step: 0.05 },
                    ] as const
                  ).map((c) => (
                    <div key={c.key} className="flex items-center gap-2">
                      <span className="text-[10px] text-[#959eb3] w-14 shrink-0">{c.label}</span>
                      <input
                        type="range"
                        aria-label={`Color ${c.label}`}
                        min={c.min}
                        max={c.max}
                        step={c.step}
                        value={activeClipPro.color[c.key]}
                        onChange={(e) =>
                          onDispatch({
                            type: 'UPDATE_PRO_CLIP',
                            clipId: activeClip.id,
                            color: { [c.key]: parseFloat(e.target.value) },
                          })
                        }
                        className="nle-slider flex-1"
                      />
                      <span className="font-mono-tabular text-[10px] text-[#d5dbe8] w-8 text-right">
                        {activeClipPro.color[c.key].toFixed(2)}
                      </span>
                    </div>
                  ))}
                </div>

                {/* 3-Way Color Wheels: Lift / Gamma / Gain */}
                <div className="pt-2 border-t border-[#252a36] space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-[#cfd5e2]">
                      3-Way Wheels (Lift / Gamma / Gain)
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatch({
                          type: 'UPDATE_PRO_CLIP',
                          clipId: activeClip.id,
                          color: {
                            lift: [0, 0, 0],
                            gamma: [1, 1, 1],
                            gain: [1, 1, 1],
                          },
                        })
                      }
                      className="text-[9px] text-[#8d96aa] hover:text-white"
                    >
                      Reset
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        {
                          key: 'lift' as const,
                          label: 'Lift',
                          val: activeClipPro.color.lift || [0, 0, 0],
                          min: -0.35,
                          max: 0.35,
                          base: 0,
                          accent: 'from-sky-950 via-[#151822] to-indigo-950',
                        },
                        {
                          key: 'gamma' as const,
                          label: 'Gamma',
                          val: activeClipPro.color.gamma || [1, 1, 1],
                          min: 0.65,
                          max: 1.45,
                          base: 1,
                          accent: 'from-emerald-950 via-[#151822] to-amber-950',
                        },
                        {
                          key: 'gain' as const,
                          label: 'Gain',
                          val: activeClipPro.color.gain || [1, 1, 1],
                          min: 0.65,
                          max: 1.5,
                          base: 1,
                          accent: 'from-amber-950 via-[#151822] to-rose-950',
                        },
                      ] as const
                    ).map((wheel) => {
                      const avg = (wheel.val[0] + wheel.val[1] + wheel.val[2]) / 3;
                      const warmth = wheel.val[0] - wheel.val[2];
                      return (
                        <div
                          key={wheel.key}
                          className="rounded-md bg-[#11141c] border border-[#262c3a] p-1.5 space-y-1"
                        >
                          <div className="flex items-center justify-between text-[9px]">
                            <span className="font-semibold text-[#c9d1e0]">{wheel.label}</span>
                            <span className="font-mono-tabular text-[#8e98ad]">
                              {avg.toFixed(2)}
                            </span>
                          </div>
                          {/* Interactive Color Disc */}
                          <div
                            className={`relative mx-auto w-11 h-11 rounded-full bg-gradient-to-br ${wheel.accent} border border-[#343c50]`}
                          >
                            <div
                              style={{
                                left: `${Math.max(15, Math.min(85, 50 + warmth * 90))}%`,
                                top: `${Math.max(15, Math.min(85, 50 - (avg - wheel.base) * 80))}%`,
                              }}
                              className="absolute -translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-white ring-2 ring-blue-400/70 pointer-events-none"
                            />
                          </div>
                          <input
                            type="range"
                            aria-label={`${wheel.label} Master`}
                            min={wheel.min}
                            max={wheel.max}
                            step={0.02}
                            value={avg}
                            onChange={(e) => {
                              const v = parseFloat(e.target.value);
                              const d = v - avg;
                              onDispatch({
                                type: 'UPDATE_PRO_CLIP',
                                clipId: activeClip.id,
                                color: {
                                  [wheel.key]: [
                                    Number((wheel.val[0] + d).toFixed(3)),
                                    Number((wheel.val[1] + d).toFixed(3)),
                                    Number((wheel.val[2] + d).toFixed(3)),
                                  ],
                                },
                              });
                            }}
                            className="nle-slider w-full"
                          />
                          <input
                            type="range"
                            aria-label={`${wheel.label} Warmth Balance`}
                            min={-0.3}
                            max={0.3}
                            step={0.02}
                            value={warmth}
                            onChange={(e) => {
                              const w = parseFloat(e.target.value);
                              onDispatch({
                                type: 'UPDATE_PRO_CLIP',
                                clipId: activeClip.id,
                                color: {
                                  [wheel.key]: [
                                    Number((avg + w * 0.5).toFixed(3)),
                                    Number(avg.toFixed(3)),
                                    Number((avg - w * 0.5).toFixed(3)),
                                  ],
                                },
                              });
                            }}
                            className="nle-slider w-full"
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Shape / Linear / Radial Masking */}
                <div className="pt-2 border-t border-[#252a36] space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-[#cfd5e2]">Masking</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(activeClipPro.mask?.enabled)}
                      aria-label="Toggle Clip Mask"
                      onClick={() =>
                        onDispatch({
                          type: 'UPDATE_CLIP_MASK',
                          clipId: activeClip.id,
                          mask: {
                            enabled: !activeClipPro.mask?.enabled,
                            shape: activeClipPro.mask?.shape || 'circle',
                          },
                        })
                      }
                      className={`w-8 h-4 rounded-full p-0.5 transition-colors ${
                        activeClipPro.mask?.enabled ? 'bg-cyan-600' : 'bg-[#2a303f]'
                      }`}
                    >
                      <div
                        className={`w-3 h-3 rounded-full bg-white transition-transform ${
                          activeClipPro.mask?.enabled ? 'translate-x-4' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        { id: 'circle', label: 'Circle' },
                        { id: 'rectangle', label: 'Rect' },
                        { id: 'linear', label: 'Linear' },
                      ] as Array<{ id: ClipMaskSettings['shape']; label: string }>
                    ).map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() =>
                          onDispatch({
                            type: 'UPDATE_CLIP_MASK',
                            clipId: activeClip.id,
                            mask: { enabled: true, shape: s.id },
                          })
                        }
                        className={`py-1 rounded text-[10px] font-semibold transition-colors ${
                          activeClipPro.mask?.enabled && activeClipPro.mask.shape === s.id
                            ? 'bg-cyan-600 text-white'
                            : 'bg-[#202533] text-[#9aa3b8] hover:text-white'
                        }`}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                  {activeClipPro.mask?.enabled && (
                    <div className="space-y-1 pt-0.5">
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] text-[#959eb3] w-14 shrink-0">Size</span>
                        <input
                          type="range"
                          aria-label="Mask Size"
                          min={0.12}
                          max={0.95}
                          step={0.02}
                          value={activeClipPro.mask.width}
                          onChange={(e) => {
                            const r = parseFloat(e.target.value);
                            onDispatch({
                              type: 'UPDATE_CLIP_MASK',
                              clipId: activeClip.id,
                              mask: { width: r, height: r },
                            });
                          }}
                          className="nle-slider flex-1"
                        />
                        <span className="font-mono-tabular text-[10px] w-8 text-right">
                          {Math.round(activeClipPro.mask.width * 100)}%
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] text-[#959eb3] w-14 shrink-0">Feather</span>
                        <input
                          type="range"
                          aria-label="Mask Feather"
                          min={0}
                          max={0.4}
                          step={0.01}
                          value={activeClipPro.mask.feather}
                          onChange={(e) =>
                            onDispatch({
                              type: 'UPDATE_CLIP_MASK',
                              clipId: activeClip.id,
                              mask: { feather: parseFloat(e.target.value) },
                            })
                          }
                          className="nle-slider flex-1"
                        />
                        <span className="font-mono-tabular text-[10px] w-8 text-right">
                          {Math.round(activeClipPro.mask.feather * 100)}%
                        </span>
                      </div>
                      <label className="flex items-center justify-between text-[10px] text-[#a4adc0] pt-0.5">
                        <span>Invert Mask</span>
                        <input
                          type="checkbox"
                          checked={activeClipPro.mask.invert}
                          onChange={(e) =>
                            onDispatch({
                              type: 'UPDATE_CLIP_MASK',
                              clipId: activeClip.id,
                              mask: { invert: e.target.checked },
                            })
                          }
                          className="accent-cyan-500"
                        />
                      </label>
                    </div>
                  )}
                </div>

                {/* Watermark & Logo Removal (Real Pixel Inpaint / Blur / Clone) */}
                <div className="pt-2 border-t border-[#252a36]">
                  <WatermarkRemoverPanel targetClip={activeClip} onDispatch={onDispatch} compact />
                </div>

                {/* Bezier Keyframe Curve Graph (matching Reference 2 + Per-Preset Keyframes & Speed Ramp) */}
                <BezierCurveGraph
                  clip={activeClip}
                  localPlayheadFrame={Math.max(
                    0,
                    playheadFrame - (selectedClipEntry?.startFrame || 0)
                  )}
                  onAddKeyframe={(property, frame, value, easing) =>
                    onDispatch({
                      type: 'SET_KEYFRAME',
                      clipId: activeClip.id,
                      property,
                      frame,
                      value,
                      easing,
                    })
                  }
                  onUpdateEasing={(property, keyframeId, easing) =>
                    onDispatch({
                      type: 'SET_KEYFRAME_EASING',
                      clipId: activeClip.id,
                      property,
                      keyframeId,
                      easing,
                    })
                  }
                  onRemoveKeyframe={(property, keyframeId) =>
                    onDispatch({
                      type: 'REMOVE_KEYFRAME',
                      clipId: activeClip.id,
                      property,
                      keyframeId,
                    })
                  }
                  onAddPresetKeyframe={(stackItemId, paramKey, frame, value, easing) =>
                    onDispatch({
                      type: 'SET_PRESET_KEYFRAME',
                      clipId: activeClip.id,
                      itemId: stackItemId,
                      paramKey,
                      frame,
                      value,
                      easing,
                    })
                  }
                  onUpdatePresetEasing={(stackItemId, paramKey, keyframeId, easing) =>
                    onDispatch({
                      type: 'SET_PRESET_KEYFRAME_EASING',
                      clipId: activeClip.id,
                      itemId: stackItemId,
                      paramKey,
                      keyframeId,
                      easing,
                    })
                  }
                  onRemovePresetKeyframe={(stackItemId, paramKey, keyframeId) =>
                    onDispatch({
                      type: 'REMOVE_PRESET_KEYFRAME',
                      clipId: activeClip.id,
                      itemId: stackItemId,
                      paramKey,
                      keyframeId,
                    })
                  }
                />
              </>
            )}

            {inspectorTab === 'audio' && activeClip && activeClipPro && (
              <div className="space-y-2.5">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-[#a4adc0] w-14 shrink-0">Gain</span>
                    <input
                      type="range"
                      aria-label="Pro Clip Gain"
                      min={0}
                      max={1.5}
                      step={0.05}
                      value={activeClipPro.audio.volume}
                      onChange={(e) =>
                        onDispatch({
                          type: 'UPDATE_PRO_CLIP',
                          clipId: activeClip.id,
                          audio: { volume: parseFloat(e.target.value) },
                        })
                      }
                      className="nle-slider flex-1"
                    />
                    <span className="font-mono-tabular text-[10px] w-9 text-right">
                      {Math.round(activeClipPro.audio.volume * 100)}%
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-[#a4adc0] w-14 shrink-0">Pan</span>
                    <input
                      type="range"
                      aria-label="Pro Stereo Pan"
                      min={-1}
                      max={1}
                      step={0.05}
                      value={activeClipPro.audio.pan}
                      onChange={(e) =>
                        onDispatch({
                          type: 'UPDATE_PRO_CLIP',
                          clipId: activeClip.id,
                          audio: { pan: parseFloat(e.target.value) },
                        })
                      }
                      className="nle-slider flex-1"
                    />
                    <span className="font-mono-tabular text-[10px] w-9 text-right">
                      {activeClipPro.audio.pan.toFixed(2)}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-[#a4adc0] w-14 shrink-0">Noise Red.</span>
                    <input
                      type="range"
                      aria-label="AI Noise Reduction"
                      min={0}
                      max={1}
                      step={0.05}
                      value={activeClipPro.audio.noiseReduction}
                      onChange={(e) =>
                        onDispatch({
                          type: 'UPDATE_PRO_CLIP',
                          clipId: activeClip.id,
                          audio: { noiseReduction: parseFloat(e.target.value) },
                        })
                      }
                      className="nle-slider flex-1"
                    />
                    <span className="font-mono-tabular text-[10px] w-9 text-right">
                      {Math.round(activeClipPro.audio.noiseReduction * 100)}%
                    </span>
                  </div>
                </div>

                {/* 3-Band Parametric EQ */}
                <div className="border-t border-[#262b38] pt-2 space-y-1.5">
                  <div className="text-[10px] font-semibold text-[#c9d1e0]">3-Band EQ</div>
                  {(
                    [
                      { key: 'eqLowDb', label: 'Low 120Hz', aria: 'EQ Low Gain' },
                      { key: 'eqMidDb', label: 'Mid 1kHz', aria: 'EQ Mid Gain' },
                      { key: 'eqHighDb', label: 'High 8kHz', aria: 'EQ High Gain' },
                    ] as const
                  ).map((band) => {
                    const val = activeClipPro.audio[band.key] ?? 0;
                    return (
                      <div key={band.key} className="flex items-center gap-2">
                        <span className="text-[10px] text-[#98a2b5] w-14 shrink-0">{band.label}</span>
                        <input
                          type="range"
                          aria-label={band.aria}
                          min={-12}
                          max={12}
                          step={0.5}
                          value={val}
                          onChange={(e) =>
                            onDispatch({
                              type: 'UPDATE_PRO_CLIP',
                              clipId: activeClip.id,
                              audio: { [band.key]: parseFloat(e.target.value) },
                            })
                          }
                          className="nle-slider flex-1"
                        />
                        <span className="font-mono-tabular text-[10px] text-[#d5dbe8] w-10 text-right">
                          {val >= 0 ? '+' : ''}
                          {val.toFixed(1)}dB
                        </span>
                      </div>
                    );
                  })}
                </div>

                {/* Dynamics Compressor */}
                <div className="border-t border-[#262b38] pt-2 space-y-1.5">
                  <div className="text-[10px] font-semibold text-[#c9d1e0]">Dynamics Compressor</div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-[#98a2b5] w-14 shrink-0">Threshold</span>
                    <input
                      type="range"
                      aria-label="Compressor Threshold"
                      min={-48}
                      max={0}
                      step={1}
                      value={activeClipPro.audio.compressorThresholdDb ?? -18}
                      onChange={(e) =>
                        onDispatch({
                          type: 'UPDATE_PRO_CLIP',
                          clipId: activeClip.id,
                          audio: { compressorThresholdDb: parseFloat(e.target.value) },
                        })
                      }
                      className="nle-slider flex-1"
                    />
                    <span className="font-mono-tabular text-[10px] text-[#d5dbe8] w-10 text-right">
                      {Math.round(activeClipPro.audio.compressorThresholdDb ?? -18)}dB
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-[#98a2b5] w-14 shrink-0">Ratio</span>
                    <input
                      type="range"
                      aria-label="Compressor Ratio"
                      min={1}
                      max={12}
                      step={0.5}
                      value={activeClipPro.audio.compressorRatio ?? 2.5}
                      onChange={(e) =>
                        onDispatch({
                          type: 'UPDATE_PRO_CLIP',
                          clipId: activeClip.id,
                          audio: { compressorRatio: parseFloat(e.target.value) },
                        })
                      }
                      className="nle-slider flex-1"
                    />
                    <span className="font-mono-tabular text-[10px] text-[#d5dbe8] w-10 text-right">
                      {(activeClipPro.audio.compressorRatio ?? 2.5).toFixed(1)}:1
                    </span>
                  </div>
                </div>

                <label className="block space-y-1 border-t border-[#262b38] pt-2">
                  <span className="text-[10px] text-[#a4adc0]">Audio Routing Bus</span>
                  <select
                    aria-label="Audio Routing Bus"
                    value={activeClipPro.audio.routingBus}
                    onChange={(e) =>
                      onDispatch({
                        type: 'UPDATE_PRO_CLIP',
                        clipId: activeClip.id,
                        audio: { routingBus: e.target.value },
                      })
                    }
                    className="w-full rounded bg-[#101319] border border-[#2b3140] px-2 py-1 text-[11px] text-white"
                  >
                    <option value="Main Out">Main Out</option>
                    <option value="Dialogue">Dialogue Bus</option>
                    <option value="SFX">SFX &amp; Ambience</option>
                    <option value="Music">Music Submix</option>
                  </select>
                </label>
              </div>
            )}

            {inspectorTab === 'effects' && (
              <div className="space-y-3">
                <PresetEffectsStudio
                  timeline={timeline}
                  activeClip={activeClip}
                  playheadFrame={playheadFrame}
                  copiedAttributes={copiedAttributes}
                  onCopyAttributes={onCopyAttributes}
                  onDispatch={onDispatch}
                  onSeekFrame={onSeekFrame}
                  initialTab={effectsInitialTab}
                  compact
                />

                {activeClip && (
                  <div className="rounded-lg border border-[#2a3245] bg-[#131720] p-2.5 text-[10px] text-[#98a5be] space-y-1">
                    <div className="font-semibold text-white">Simple Mode Modifier Layer</div>
                    <div className="font-mono-tabular">
                      Vol Offset: {activeClip.metadata['cutcraft.simple'].volumeOffset >= 0 ? '+' : ''}
                      {Math.round(activeClip.metadata['cutcraft.simple'].volumeOffset * 100)}%
                    </div>
                    <div className="font-mono-tabular">
                      Glow Offset: {activeClip.metadata['cutcraft.simple'].glowOffset >= 0 ? '+' : ''}
                      {Math.round(activeClip.metadata['cutcraft.simple'].glowOffset * 100)}%
                    </div>
                    <div className="font-mono-tabular">
                      Speed Mult: {activeClip.metadata['cutcraft.simple'].speedMultiplier}x
                    </div>
                  </div>
                )}
              </div>
            )}

            {inspectorTab === 'metadata' && activeClip && (
              <div className="space-y-2.5 text-[11px]">
                <div className="rounded bg-[#11141b] border border-[#252b38] p-2.5 space-y-1.5 font-mono-tabular">
                  <div className="text-blue-300 font-semibold">OTIO Clip.2 Metadata</div>
                  <div className="text-[#a4adc0]">ID: {activeClip.id}</div>
                  <div className="text-[#a4adc0]">
                    Source In: {toTimecode(activeClip.source_range.start_time)}
                  </div>
                  <div className="text-[#a4adc0]">
                    Duration: {activeClip.source_range.duration.value}f @ {activeClip.source_range.duration.rate}fps
                  </div>
                  <div className="text-[#a4adc0]">
                    Media Res: {activeClip.media_reference.width}×{activeClip.media_reference.height}
                  </div>
                  <div className="text-[#a4adc0] truncate">
                    URL: {activeClip.media_reference.target_url}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={onOpenOtioModal}
                  className="w-full rounded-lg bg-[#242c3e] hover:bg-[#2f3a52] border border-[#354059] py-2 text-xs font-medium text-white transition-colors"
                >
                  Inspect .otio JSON &amp; Rust Native Handoff
                </button>
              </div>
            )}

            {inspectorTab === 'ai' && (
              <div className="space-y-3">
                {/* Watermark & Logo Remover */}
                <WatermarkRemoverPanel targetClip={activeClip} onDispatch={onDispatch} compact />

                {/* Auto Captions & Transcript Editor */}
                <div className="pt-2 border-t border-[#252a36] space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-white flex items-center gap-1.5">
                      <Captions className="w-3.5 h-3.5 text-blue-400" />
                      Transcript &amp; Captions
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        const segs = await aiAccelerator.generateCaptions(timeline);
                        onDispatch({ type: 'AI_APPLY_CAPTIONS', segments: segs });
                        setToolFeedback(`Generated ${segs.length} synced captions on V2.`);
                      }}
                      className="rounded bg-blue-600 hover:bg-blue-500 px-2 py-0.5 text-[10px] font-semibold text-white"
                    >
                      Auto-Generate
                    </button>
                  </div>
                  <div className="space-y-1.5 max-h-[130px] overflow-y-auto">
                    {timeline.metadata['cutcraft.transcript'].map((seg) => (
                      <div key={seg.id} className="rounded bg-[#11141b] border border-[#262c3a] p-1.5">
                        <button
                          type="button"
                          onClick={() => onSeekFrame(seg.start.value)}
                          className="text-[10px] font-mono-tabular text-blue-400 hover:underline mb-0.5"
                        >
                          {toTimecode(seg.start, true)}
                        </button>
                        <input
                          type="text"
                          aria-label={`Transcript segment ${seg.id}`}
                          value={seg.text}
                          onChange={(e) =>
                            onDispatch({
                              type: 'AI_UPDATE_TRANSCRIPT_SEGMENT',
                              segmentId: seg.id,
                              text: e.target.value,
                            })
                          }
                          className="w-full bg-transparent text-[11px] text-[#e1e6f0] focus:outline-none"
                        />
                      </div>
                    ))}
                  </div>
                </div>

                {/* Silence Detector & Cut */}
                <div className="pt-2 border-t border-[#252a36] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-white flex items-center gap-1.5">
                      <Mic className="w-3.5 h-3.5 text-emerald-400" />
                      Silence Detector
                    </span>
                    <span className="font-mono-tabular text-[10px] text-[#9aa4b8]">
                      {silenceThresholdDb} dBFS
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label="Silence threshold dBFS"
                    min={-42}
                    max={-12}
                    step={1}
                    value={silenceThresholdDb}
                    onChange={(e) => setSilenceThresholdDb(Number(e.target.value))}
                    className="nle-slider w-full"
                  />
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await aiAccelerator.detectSilences(
                          timeline,
                          silenceThresholdDb,
                          0.5
                        );
                        setDetectedSilences(res);
                        setToolFeedback(`Detected ${res.length} silent regions below ${silenceThresholdDb} dBFS.`);
                      }}
                      className="flex-1 rounded bg-[#252b38] hover:bg-[#313849] py-1.5 text-[11px] font-medium text-white"
                    >
                      Scan ({detectedSilences.length})
                    </button>
                    <button
                      type="button"
                      disabled={detectedSilences.length === 0}
                      onClick={() => {
                        const v1 = tracks.find(
                          (t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V1'
                        );
                        if (!v1 || detectedSilences.length === 0) return;
                        onDispatch({
                          type: 'AI_REMOVE_SILENCES',
                          trackId: v1.id,
                          silenceRanges: detectedSilences.map((s) => ({
                            startFrame: s.range.start_time.value,
                            endFrame: s.range.start_time.value + s.range.duration.value,
                          })),
                        });
                        setDetectedSilences([]);
                        setToolFeedback('Ripple-cut detected silences with Sync-Lock.');
                      }}
                      className="flex-1 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 py-1.5 text-[11px] font-semibold text-white"
                    >
                      Cut Silences
                    </button>
                  </div>
                </div>

                {/* Smart Reframe */}
                <div className="pt-2 border-t border-[#252a36] space-y-1.5">
                  <span className="text-[11px] font-semibold text-white flex items-center gap-1.5">
                    <Wand2 className="w-3.5 h-3.5 text-amber-400" />
                    Smart Reframe
                  </span>
                  <div className="grid grid-cols-3 gap-1">
                    {(['16:9', '9:16', '1:1'] as AspectRatioPreset[]).map((ratio) => (
                      <button
                        key={ratio}
                        type="button"
                        onClick={async () => {
                          const res = await aiAccelerator.computeSmartReframe(timeline, ratio);
                          onDispatch({
                            type: 'AI_SMART_REFRAME',
                            aspectRatio: res.aspectRatio,
                            offsets: res.clipOffsets,
                          });
                        }}
                        className={`py-1 rounded text-[11px] font-semibold ${
                          settings.aspectRatio === ratio
                            ? 'bg-blue-600 text-white'
                            : 'bg-[#222734] text-[#98a2b8] hover:text-white'
                        }`}
                      >
                        {ratio}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* MIDDLE PRO EDIT TOOLBAR (matching Reference 2) */}
      <div
        role="toolbar"
        aria-label="Pro NLE Editing Tools"
        className="h-12 shrink-0 bg-[#1a1d26] border-b border-[#262b38] px-3 flex items-center justify-between gap-2 overflow-x-auto select-none"
      >
        <div className="flex items-center gap-1 mx-auto">
          {EDIT_TOOLS.map(({ id, label, shortcut, icon: Icon }) => {
            const active = activeTool === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onChangeTool(id)}
                title={`${label} (${shortcut})`}
                className={`px-2.5 py-1 rounded-md flex flex-col items-center justify-center gap-0.5 transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-blue-600/25 text-blue-300 border border-blue-500/50'
                    : 'text-[#aeb7ca] hover:bg-[#252a38] hover:text-white border border-transparent'
                }`}
              >
                <div className="flex items-center gap-1">
                  <Icon className="w-3.5 h-3.5" />
                  <span className="text-[10px] font-mono-tabular font-semibold">{shortcut}</span>
                </div>
                <span className="text-[10px] leading-none">{label}</span>
              </button>
            );
          })}

          <div className="h-7 w-px bg-[#2c3242] mx-1.5" />

          {/* Razor All */}
          <button
            type="button"
            onClick={() => {
              onDispatch({ type: 'RAZOR_ALL', splitFrame: playheadFrame });
              setToolFeedback(`Razor All at ${toTimecode(rationalTime(playheadFrame, fps), true)}`);
            }}
            className="px-2.5 py-1 rounded-md flex flex-col items-center justify-center gap-0.5 text-[#aeb7ca] hover:bg-[#252a38] hover:text-white whitespace-nowrap shrink-0"
          >
            <span className="text-[10px] font-mono-tabular font-semibold">
              {activeBindings.razorAll}
            </span>
            <span className="text-[10px] leading-none">Razor All</span>
          </button>

          {/* Add Marker */}
          <button
            type="button"
            onClick={() =>
              onDispatch({
                type: 'ADD_MARKER',
                name: `Marker ${timeline.metadata['cutcraft.markers'].length + 1}`,
                frame: playheadFrame,
                color: 'CYAN',
              })
            }
            className="px-2.5 py-1 rounded-md flex flex-col items-center justify-center gap-0.5 text-[#aeb7ca] hover:bg-[#252a38] hover:text-white whitespace-nowrap shrink-0"
          >
            <MapPin className="w-3.5 h-3.5" />
            <span className="text-[10px] leading-none">Add Marker</span>
          </button>

          {/* Snap Toggle */}
          <button
            type="button"
            onClick={() =>
              onDispatch({ type: 'UPDATE_SETTINGS', patch: { snapEnabled: !settings.snapEnabled } })
            }
            className={`px-2.5 py-1 rounded-md flex flex-col items-center justify-center gap-0.5 whitespace-nowrap shrink-0 ${
              settings.snapEnabled
                ? 'text-blue-300 bg-blue-600/20'
                : 'text-[#8791a6] hover:text-white'
            }`}
          >
            <Magnet className="w-3.5 h-3.5" />
            <span className="text-[10px] leading-none">Snap (N)</span>
          </button>

          {/* Link Selection Toggle */}
          <button
            type="button"
            onClick={() =>
              onDispatch({
                type: 'UPDATE_SETTINGS',
                patch: { linkSelection: !settings.linkSelection },
              })
            }
            className={`px-2.5 py-1 rounded-md flex flex-col items-center justify-center gap-0.5 whitespace-nowrap shrink-0 ${
              settings.linkSelection
                ? 'text-blue-300 bg-blue-600/20'
                : 'text-[#8791a6] hover:text-white'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span className="text-[10px] leading-none">Link Selection</span>
          </button>

          {/* Transitions Quick Open */}
          <button
            type="button"
            onClick={() => {
              setInspectorTab('effects');
              setEffectsInitialTab('transitions');
              setToolFeedback('Opened Transitions library in Inspector.');
            }}
            className={`px-2.5 py-1 rounded-md flex flex-col items-center justify-center gap-0.5 whitespace-nowrap shrink-0 ${
              inspectorTab === 'effects' && effectsInitialTab === 'transitions'
                ? 'text-blue-300 bg-blue-600/20'
                : 'text-[#aeb7ca] hover:bg-[#252a38] hover:text-white'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span className="text-[10px] leading-none">Transitions</span>
          </button>

          {/* Watermark Clean Quick Open */}
          <button
            type="button"
            onClick={() => {
              setInspectorTab('ai');
              setToolFeedback('Opened Watermark & Logo Remover in Inspector.');
            }}
            className={`px-2.5 py-1 rounded-md flex flex-col items-center justify-center gap-0.5 whitespace-nowrap shrink-0 ${
              inspectorTab === 'ai'
                ? 'text-cyan-300 bg-cyan-500/20'
                : 'text-[#aeb7ca] hover:bg-[#252a38] hover:text-white'
            }`}
          >
            <Eraser className="w-3.5 h-3.5" />
            <span className="text-[10px] leading-none">Clean</span>
          </button>

          {/* Delete Selected Clip */}
          <button
            type="button"
            onClick={() => {
              if (!selectedClipEntry) {
                setToolFeedback('Select a clip on the timeline to delete.');
                return;
              }
              const isPrimary = selectedClipEntry.track.metadata['cutcraft.track'].code === 'V1';
              const ok = onDispatch({
                type: 'REMOVE_CLIP',
                trackId: selectedClipEntry.track.id,
                clipId: selectedClipEntry.clip.id,
                ripple: isPrimary,
                enforceSyncLock: isPrimary,
              });
              if (ok === false) {
                setToolFeedback('Cannot delete clip on a locked track.');
              } else {
                onSelectClip(null);
                setToolFeedback(`Deleted ${selectedClipEntry.clip.name}`);
              }
            }}
            title="Delete selected clip (Del / Backspace)"
            className="px-2.5 py-1 rounded-md flex flex-col items-center justify-center gap-0.5 text-[#aeb7ca] hover:bg-red-500/20 hover:text-red-300 whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span className="text-[10px] leading-none">Delete</span>
          </button>

          <div className="h-7 w-px bg-[#2c3242] mx-1.5" />

          {/* Pro Keymap Profile Switcher & Shortcut Reference */}
          <div className="flex items-center gap-1.5 shrink-0">
            <select
              aria-label="Keymap Profile"
              value={shortcutProfileId}
              onChange={(e) => {
                const nextProfile = e.target.value as ShortcutProfileId;
                onDispatch({ type: 'SET_SHORTCUT_PROFILE', profile: nextProfile });
                setToolFeedback(`Keymap switched to ${SHORTCUT_PROFILES[nextProfile].name}`);
              }}
              className="h-7 rounded-md bg-[#12151d] border border-[#2b3242] px-2 text-[10px] font-medium text-[#d4dceb] hover:border-[#3e4860] focus:outline-none focus:border-blue-500"
            >
              {(Object.keys(SHORTCUT_PROFILES) as ShortcutProfileId[]).map((pid) => (
                <option key={pid} value={pid}>
                  {SHORTCUT_PROFILES[pid].name}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label="Keyboard Shortcuts Reference"
              aria-expanded={showKeymapSheet}
              onClick={() => setShowKeymapSheet((prev) => !prev)}
              className={`h-7 px-2 rounded-md border flex items-center gap-1 text-[10px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                showKeymapSheet
                  ? 'bg-blue-600/25 border-blue-500/50 text-blue-300'
                  : 'bg-[#12151d] border-[#2b3242] text-[#aeb7ca] hover:text-white hover:bg-[#252a38]'
              }`}
            >
              <Keyboard className="w-3.5 h-3.5" />
              <span>Keys</span>
            </button>
          </div>
        </div>
      </div>

      {/* Compact Keyboard Shortcuts Reference Dialog */}
      {showKeymapSheet && (
        <div
          role="dialog"
          aria-label="Active Keymap Reference"
          className="fixed bottom-3 right-3 z-40 w-80 rounded-xl border border-[#323a4f] bg-[#161a23]/95 backdrop-blur-md shadow-2xl p-3.5 text-[11px]"
        >
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#262c3a]">
            <div>
              <div className="font-semibold text-white">{activeShortcutProfile.name}</div>
              <div className="text-[10px] text-[#8f99ad]">{activeShortcutProfile.description}</div>
            </div>
            <button
              type="button"
              aria-label="Close shortcuts reference"
              onClick={() => setShowKeymapSheet(false)}
              className="p-1 rounded hover:bg-[#252b39] text-[#98a2b8] hover:text-white"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
            {(
              [
                ['Select Tool', activeBindings.selectTool],
                ['Blade / Razor', activeBindings.bladeTool],
                ['Razor All', activeBindings.razorAll],
                ['Ripple Trim', activeBindings.rippleTool],
                ['Roll Trim', activeBindings.rollTool],
                ['Slip / Slide', `${activeBindings.slipTool} / ${activeBindings.slideTool}`],
                ['Rate Stretch', activeBindings.rateTool],
                ['Add Marker', activeBindings.addMarker],
                ['Play / Pause', activeBindings.playPause],
                ['Default Dissolve', activeBindings.applyDefaultTransition],
                ['Copy FX', activeBindings.copyAttributes],
                ['Paste FX', activeBindings.pasteAttributes],
              ] as Array<[string, string]>
            ).map(([action, keyLabel]) => (
              <div key={action} className="flex items-center justify-between gap-1.5">
                <span className="text-[#a4adc0] truncate">{action}</span>
                <kbd className="px-1.5 py-0.5 rounded bg-[#232938] border border-[#343c52] font-mono-tabular text-[10px] text-blue-200 shrink-0">
                  {keyLabel}
                </kbd>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* LOWER SPLIT: Multi-Track Timeline (Left) + Multi-Channel Audio Mixer (Right) */}
      <div className="h-[255px] shrink-0 flex min-h-0 overflow-hidden">
        {/* Multi-Track Timeline */}
        <section
          aria-label="Multi-Track Timeline"
          className="flex-1 flex flex-col min-w-0 bg-[#14171f] select-none overflow-hidden"
        >
          {/* Timeline Sub-Header */}
          <div className="h-7 px-2.5 border-b border-[#252a36] bg-[#181b23] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold text-[#d2d7e3]">Multi-Track Timeline</span>
              <button
                type="button"
                onClick={() => onDispatch({ type: 'ADD_TRACK', kind: 'Video' })}
                className="px-1.5 py-0.5 rounded bg-[#232836] hover:bg-[#2f3648] text-[10px] text-blue-300 font-medium"
              >
                +V
              </button>
              <button
                type="button"
                onClick={() => onDispatch({ type: 'ADD_TRACK', kind: 'Audio' })}
                className="px-1.5 py-0.5 rounded bg-[#232836] hover:bg-[#2f3648] text-[10px] text-emerald-300 font-medium"
              >
                +A
              </button>
              {toolFeedback && (
                <span className="text-[10px] text-blue-300 truncate max-w-[300px]">
                  · {toolFeedback}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Sparkles className="w-3 h-3 text-[#7a8499]" />
              <input
                type="range"
                aria-label="Pro timeline zoom"
                min={20}
                max={95}
                value={zoomPxPerSec}
                onChange={(e) => setZoomPxPerSec(Number(e.target.value))}
                className="nle-slider w-24"
              />
            </div>
          </div>

          <div className="flex flex-1 min-h-0 overflow-hidden">
            {/* Track Headers Column (V2, V1, A2, A1) */}
            <div className="w-[185px] shrink-0 bg-[#171a22] border-r border-[#272c39] overflow-y-auto">
              <div className="h-6 border-b border-[#252a36] px-2 flex items-center text-[10px] font-mono-tabular text-[#7d879c]">
                {toTimecode(rationalTime(playheadFrame, fps))}
              </div>
              {tracks.map((track) => {
                const hdr = track.metadata['cutcraft.track'];
                const isVideo = track.kind === 'Video';
                return (
                  <div
                    key={track.id}
                    className="h-[46px] border-b border-[#232835] flex items-stretch"
                  >
                    {/* Track Code & Patch */}
                    <button
                      type="button"
                      title="Toggle Target Patch"
                      onClick={() =>
                        onDispatch({
                          type: 'UPDATE_TRACK',
                          trackId: track.id,
                          patch: { targetPatched: !hdr.targetPatched },
                        })
                      }
                      className={`w-8 flex items-center justify-center text-[11px] font-mono-tabular font-bold border-r border-[#232835] ${
                        hdr.targetPatched
                          ? isVideo
                            ? 'bg-[#3665a8] text-white'
                            : 'bg-[#2c7d55] text-white'
                          : isVideo
                          ? 'bg-[#202d42] text-[#8eb2e6]'
                          : 'bg-[#1c3329] text-[#7cc9a2]'
                      }`}
                    >
                      {hdr.code}
                    </button>

                    {/* Track Name & Controls (Lock / Mute / Solo / Sync-Lock) */}
                    <div className="flex-1 min-w-0 px-2 py-1 flex flex-col justify-between">
                      <div className="text-[10px] font-medium text-[#d3d9e6] truncate">
                        {track.name}
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          aria-label={`Lock ${hdr.code}`}
                          onClick={() =>
                            onDispatch({
                              type: 'UPDATE_TRACK',
                              trackId: track.id,
                              patch: { locked: !hdr.locked },
                            })
                          }
                          className={`p-0.5 rounded ${
                            hdr.locked ? 'text-amber-400 bg-amber-500/15' : 'text-[#7c869b] hover:text-white'
                          }`}
                        >
                          {hdr.locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                        </button>
                        <button
                          type="button"
                          aria-label={`Mute ${hdr.code}`}
                          onClick={() =>
                            onDispatch({
                              type: 'UPDATE_TRACK',
                              trackId: track.id,
                              patch: { muted: !hdr.muted },
                            })
                          }
                          className={`p-0.5 rounded ${
                            hdr.muted ? 'text-red-400 bg-red-500/15' : 'text-[#7c869b] hover:text-white'
                          }`}
                        >
                          {isVideo ? (
                            hdr.muted ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />
                          ) : hdr.muted ? (
                            <VolumeX className="w-3 h-3" />
                          ) : (
                            <Volume2 className="w-3 h-3" />
                          )}
                        </button>
                        <button
                          type="button"
                          aria-label={`Solo ${hdr.code}`}
                          onClick={() =>
                            onDispatch({
                              type: 'UPDATE_TRACK',
                              trackId: track.id,
                              patch: { solo: !hdr.solo },
                            })
                          }
                          className={`px-1 rounded text-[9px] font-bold ${
                            hdr.solo ? 'bg-amber-500 text-black' : 'text-[#7c869b] hover:text-white'
                          }`}
                        >
                          S
                        </button>
                        <button
                          type="button"
                          title="Sync-Lock (keeps track aligned on ripple edits)"
                          aria-label={`Sync-Lock ${hdr.code}`}
                          onClick={() =>
                            onDispatch({
                              type: 'UPDATE_TRACK',
                              trackId: track.id,
                              patch: { syncLocked: !hdr.syncLocked },
                            })
                          }
                          className={`p-0.5 rounded ${
                            hdr.syncLocked ? 'text-blue-400' : 'text-[#5b6375]'
                          }`}
                        >
                          <Link2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Scrollable Multi-Track Clip Lanes */}
            <div className="flex-1 overflow-auto relative bg-[#12151c]">
              <div style={{ width: `${timelineWidthPx}px` }} className="relative min-h-full">
                {/* Ruler + Timeline Markers */}
                <div
                  ref={rulerRef}
                  onPointerDown={handleRulerPointer}
                  className="h-6 border-b border-[#252a36] bg-[#161922] relative cursor-ew-resize sticky top-0 z-10"
                >
                  {Array.from({ length: Math.ceil(totalSeconds / 4) + 1 }).map((_, idx) => {
                    const sec = idx * 4;
                    return (
                      <div
                        key={sec}
                        style={{ left: `${sec * zoomPxPerSec}px` }}
                        className="absolute top-1 text-[9px] font-mono-tabular text-[#7a8499] pl-1 border-l border-[#2d3343] h-4"
                      >
                        {toTimecode(rationalTime(sec * fps, fps))}
                      </div>
                    );
                  })}

                  {/* Timeline Markers & Detected Beat Markers */}
                  {timeline.metadata['cutcraft.markers'].map((mk) => {
                    const isBeat = Boolean(mk.metadata?.isBeat);
                    return (
                      <button
                        key={mk.id}
                        type="button"
                        title={`${isBeat ? 'Beat' : 'Marker'}: ${mk.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSeekFrame(mk.marked_range.start_time.value);
                        }}
                        style={{ left: `${(mk.marked_range.start_time.value / fps) * zoomPxPerSec}px` }}
                        className={
                          isBeat
                            ? 'absolute bottom-0 -translate-x-1/2 w-2 h-2 rotate-45 bg-cyan-300 border border-cyan-950 shadow-[0_0_6px_rgba(34,211,238,0.85)]'
                            : 'absolute bottom-0 -translate-x-1/2 w-2.5 h-2.5 rotate-45 bg-amber-400 border border-black'
                        }
                      />
                    );
                  })}
                </div>

                {/* Track Rows */}
                {tracks.map((track) => {
                  const layout = getTrackLayout(track, fps);
                  const isVideo = track.kind === 'Video';
                  const trackClips = track.children.filter(
                    (c): c is OtioClip => c.OTIO_SCHEMA === 'Clip.2'
                  );

                  return (
                    <div
                      key={track.id}
                      className={`h-[46px] border-b border-[#222734] relative ${
                        track.metadata['cutcraft.track'].muted ? 'opacity-45' : ''
                      }`}
                    >
                      {layout.map((entry) => {
                        if (entry.item.OTIO_SCHEMA === 'Transition.1') {
                          const left = (entry.start.value / fps) * zoomPxPerSec;
                          const width = Math.max(28, (entry.duration.value / fps) * zoomPxPerSec);
                          const midpoint = entry.start.value + Math.round(entry.duration.value / 2);
                          return (
                            <button
                              key={entry.item.id}
                              type="button"
                              title={`Transition: ${entry.item.name} (click to preview & edit)`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onSeekFrame(midpoint);
                                setInspectorTab('effects');
                                setEffectsInitialTab('transitions');
                                setToolFeedback(`Previewing transition: ${entry.item.name}`);
                              }}
                              style={{ left: `${left}px`, width: `${width}px` }}
                              className="absolute top-1 bottom-1 z-10 rounded bg-emerald-500/35 hover:bg-emerald-500/55 border border-emerald-300/70 flex items-center justify-center px-1 text-[9px] font-semibold text-emerald-100 truncate transition-colors"
                            >
                              {entry.item.name.split(' ')[0]}
                            </button>
                          );
                        }
                        if (entry.item.OTIO_SCHEMA !== 'Clip.2') return null;

                        const clip = entry.item;
                        const left = (entry.start.value / fps) * zoomPxPerSec;
                        const width = Math.max(36, (entry.duration.value / fps) * zoomPxPerSec);
                        const isSelected = activeClip?.id === clip.id;
                        const peaks = clip.media_reference.waveformPeaks || [];
                        const allKfs = Object.values(clip.metadata['cutcraft.pro'].keyframes || {}).flat();

                        return (
                          <div
                            key={clip.id}
                            data-testid={`pro-clip-${clip.id}`}
                            style={{ left: `${left}px`, width: `${width}px` }}
                            onClick={(e) =>
                              handleClipInteraction(
                                e,
                                track.id,
                                clip,
                                entry.start.value,
                                entry.duration.value,
                                trackClips
                              )
                            }
                            className={`absolute top-1 bottom-1 rounded overflow-hidden px-2 py-0.5 flex flex-col justify-between transition-shadow ${
                              activeTool === 'blade' ? 'cursor-crosshair' : 'cursor-pointer'
                            } ${
                              isVideo
                                ? 'bg-[#3d68a6]/90 border border-[#6ca0e8]/70 text-white'
                                : 'bg-[#2c7a57]/90 border border-[#52b889]/60 text-emerald-50'
                            } ${isSelected ? 'ring-2 ring-white shadow-lg z-[5]' : ''}`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[10px] font-semibold truncate">
                                {clip.name}
                              </span>
                              {clip.metadata['cutcraft.pro'].hasProEdits && (
                                <Diamond className="w-2.5 h-2.5 text-amber-300 shrink-0" />
                              )}
                            </div>

                            {/* Waveform on Audio Tracks / Keyframe Diamonds on Video Tracks */}
                            {!isVideo && peaks.length > 0 ? (
                              <svg
                                viewBox="0 0 180 20"
                                preserveAspectRatio="none"
                                className="w-full h-5 opacity-85"
                              >
                                {peaks.slice(0, 90).map((p, idx) => {
                                  const bh = Math.max(1.5, p * 18);
                                  return (
                                    <rect
                                      key={idx}
                                      x={idx * 2}
                                      y={(20 - bh) / 2}
                                      width="1.3"
                                      height={bh}
                                      fill="#86efac"
                                    />
                                  );
                                })}
                              </svg>
                            ) : (
                              <div className="relative h-3 w-full">
                                <div className="absolute inset-x-0 top-1/2 h-px bg-white/30" />
                                {allKfs.slice(0, 8).map((kf) => {
                                  const pct = Math.min(
                                    96,
                                    Math.max(4, (kf.time.value / Math.max(1, entry.duration.value)) * 100)
                                  );
                                  return (
                                    <span
                                      key={kf.id}
                                      style={{ left: `${pct}%` }}
                                      className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2 h-2 rotate-45 bg-[#7dd3fc] border border-[#0f172a]"
                                    />
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}

                {/* Playhead Line & Red Playhead Flag */}
                <div
                  style={{ left: `${playheadPx}px` }}
                  className="absolute top-0 bottom-0 z-20 pointer-events-none"
                >
                  <div className="-translate-x-1/2 rounded-b bg-[#ef4444] px-1.5 py-0.5 text-[9px] font-semibold text-white shadow">
                    Playhead
                  </div>
                  <div className="w-[1.5px] h-full bg-[#ef4444] -translate-x-1/2" />
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Multi-Channel Audio Mixer (Right Panel matching Reference 2) */}
        <div className="w-[275px] xl:w-[310px] shrink-0 hidden md:block">
          <AudioMixer
            timeline={timeline}
            playheadFrame={playheadFrame}
            onUpdateTrack={(trackId, patch) =>
              onDispatch({ type: 'UPDATE_TRACK', trackId, patch })
            }
            onUpdateMaster={(patch) => onDispatch({ type: 'UPDATE_SETTINGS', patch })}
          />
        </div>
      </div>
    </div>
  );
};
