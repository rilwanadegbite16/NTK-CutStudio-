import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  FileJson,
  Redo2,
  Undo2,
} from 'lucide-react';
import { ClipAttributeSnapshot, CommandStore, EditCommand } from './core/commandStore';
import {
  MediaReference,
  OtioClip,
  OtioTimeline,
  findClipById,
  getTimelineDuration,
  getTimelineTracks,
} from './core/otioSchema';
import { SHORTCUT_PROFILES, ShortcutProfileId } from './core/presetRegistry';
import { rationalTime, timeRange, toTimecode, zeroTime } from './core/rationalTime';
import { createSeedTimeline, generateDeterministicWaveform } from './core/seedProject';
import { audioEngine, decodeImportedAudioFile } from './engine/audioEngine';
import { computeFramePacing } from './engine/framePacing';
import { projectStorage } from './engine/opfsStorage';
import {
  registerImportedImage,
  registerImportedVideo,
} from './engine/syntheticFootage';
import { ExportModal } from './components/ExportModal';
import { MobileWorkspace } from './components/MobileWorkspace';
import { OtioNativeModal } from './components/OtioNativeModal';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { ProEditTool, ProWorkspace } from './components/ProWorkspace';
import { SimpleWorkspace } from './components/SimpleWorkspace';

export default function App() {
  const storeRef = useRef<CommandStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = new CommandStore(createSeedTimeline());
  }

  const [timeline, setTimeline] = useState<OtioTimeline>(() => storeRef.current!.getState());
  const [mode, setMode] = useState<'simple' | 'pro'>('simple');
  const [playheadFrame, setPlayheadFrame] = useState<number>(150); // 00:05:00 default hero frame
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [selectedClipId, setSelectedClipId] = useState<string | null>('clip-main-01');
  const [activeTool, setActiveTool] = useState<ProEditTool>('select');
  const [copiedAttributes, setCopiedAttributes] = useState<ClipAttributeSnapshot | null>(null);
  const [showExportModal, setShowExportModal] = useState<boolean>(false);
  const [showOtioModal, setShowOtioModal] = useState<boolean>(false);
  const [storageBackend, setStorageBackend] = useState<'opfs' | 'indexeddb'>('indexeddb');
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );

  const handleCopyAttributes = useCallback((clip: OtioClip) => {
    const pro = clip.metadata['cutcraft.pro'];
    const stack = clip.metadata['ntkcutstudio.presetStack'] || [];
    setCopiedAttributes({
      sourceClipName: clip.name,
      presetStack: JSON.parse(JSON.stringify(stack)),
      color: { ...pro.color },
      transform: { ...pro.transform },
      audio: { ...pro.audio },
    });
  }, []);

  // Subscribe to deterministic CommandStore updates + persist to OPFS/IDB
  useEffect(() => {
    const store = storeRef.current!;
    const unsub = store.subscribe(() => {
      const next = store.getState();
      setTimeline(next);
      void projectStorage.saveProject(next);
    });
    return unsub;
  }, []);

  // Initialize OPFS / IndexedDB storage and load last saved project if present
  useEffect(() => {
    let active = true;
    void projectStorage.initialize().then(async (backend) => {
      if (!active) return;
      setStorageBackend(backend);
      const saved = await projectStorage.loadProject('proj-epic-vlog-01');
      if (active && saved) {
        storeRef.current?.apply({ type: 'REPLACE_TIMELINE', timeline: saved });
      } else if (active && storeRef.current) {
        void projectStorage.saveProject(storeRef.current.getState());
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Responsive viewport listener for clean Desktop <-> Mobile PWA adaptation
  useEffect(() => {
    const handleResize = () => {
      setIsMobileViewport(window.innerWidth < 768);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const fps = timeline.metadata['cutcraft.settings'].fps;
  const totalDuration = getTimelineDuration(timeline);

  // Deterministic frame pacing loop anchored strictly to Web Audio API clock ONLY while playing
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    let renderedFrame = playheadFrame;

    const tick = () => {
      const audioSec = audioEngine.getCurrentTimeSeconds();
      const decision = computeFramePacing(audioSec, renderedFrame, fps, totalDuration.value);

      if (decision.action === 'ended') {
        audioEngine.pause();
        setIsPlaying(false);
        setPlayheadFrame(0);
        audioEngine.seek(0);
        return;
      }

      if (decision.action === 'advance' || decision.action === 'drop') {
        renderedFrame = decision.targetFrame;
        setPlayheadFrame(decision.targetFrame);
      }
      // On 'hold', skip redundant React state updates until PTS reaches the next frame

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, fps, totalDuration.value]);

  const handleDispatch = useCallback((cmd: EditCommand) => {
    storeRef.current?.apply(cmd);
  }, []);

  const handleUndo = useCallback(() => {
    storeRef.current?.undo();
  }, []);

  const handleRedo = useCallback(() => {
    storeRef.current?.redo();
  }, []);

  const handleSeekFrame = useCallback(
    (frame: number) => {
      const clamped = Math.max(0, Math.min(Math.max(1, totalDuration.value), Math.round(frame)));
      setPlayheadFrame(clamped);
      audioEngine.seek(clamped / fps);
    },
    [fps, totalDuration.value]
  );

  const handleTogglePlay = useCallback(() => {
    if (isPlaying) {
      audioEngine.pause();
      setIsPlaying(false);
    } else {
      const startSec = playheadFrame / fps;
      audioEngine.play(timeline, startSec);
      setIsPlaying(true);
    }
  }, [isPlaying, playheadFrame, fps, timeline]);

  // Global NLE keyboard shortcuts honoring active profile (Default / Premiere Pro / DaVinci / CapCut)
  useEffect(() => {
    const profileId = (timeline.metadata['ntkcutstudio.shortcutProfile'] ||
      'default') as ShortcutProfileId;
    const bindings = (SHORTCUT_PROFILES[profileId] || SHORTCUT_PROFILES.default).bindings;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
        return;
      }

      const k = e.key.toLowerCase();

      // Copy / Paste Clip Attributes (Alt+C / Alt+V across both modes)
      if (e.altKey && k === 'c' && selectedClipId) {
        const found = findClipById(timeline, selectedClipId);
        if (found) {
          e.preventDefault();
          handleCopyAttributes(found.clip);
        }
        return;
      }
      if (e.altKey && k === 'v' && selectedClipId && copiedAttributes) {
        e.preventDefault();
        handleDispatch({
          type: 'PASTE_CLIP_ATTRIBUTES',
          targetClipId: selectedClipId,
          snapshot: copiedAttributes,
        });
        return;
      }

      // Apply Default Transition (Shift+D across both modes)
      if (e.shiftKey && k === 'd') {
        const v1 = getTimelineTracks(timeline).find((t) => t.kind === 'Video');
        if (v1) {
          e.preventDefault();
          handleDispatch({
            type: 'APPLY_TRANSITION_PRESET',
            trackId: v1.id,
            afterClipId: selectedClipId || undefined,
            transitionType: 'SMPTE_Dissolve',
            name: 'Cross Dissolve',
            durationSec: 0.7,
          });
        }
        return;
      }

      if (mode === 'pro') {
        const bladeKey = bindings.bladeTool.toLowerCase();
        const selectKey = bindings.selectTool.toLowerCase();
        const rippleKey = bindings.rippleTool.toLowerCase();
        const rollKey = bindings.rollTool.toLowerCase();
        const slipKey = bindings.slipTool.toLowerCase();
        const slideKey = bindings.slideTool.toLowerCase();
        const rateKey = bindings.rateTool.toLowerCase();

        if (e.shiftKey && k === bladeKey) {
          e.preventDefault();
          handleDispatch({ type: 'RAZOR_ALL', splitFrame: playheadFrame });
        } else if (!e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
          if (k === selectKey) setActiveTool('select');
          else if (k === bladeKey) setActiveTool('blade');
          else if (k === rippleKey) setActiveTool('ripple');
          else if (k === rollKey) setActiveTool('roll');
          else if (k === slipKey) setActiveTool('slip');
          else if (k === slideKey) setActiveTool('slide');
          else if (k === rateKey) setActiveTool('rate');
          else if (k === 'm') {
            handleDispatch({
              type: 'ADD_MARKER',
              name: `Marker ${timeline.metadata['cutcraft.markers'].length + 1}`,
              frame: playheadFrame,
              color: 'CYAN',
            });
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    mode,
    playheadFrame,
    selectedClipId,
    copiedAttributes,
    timeline,
    handleCopyAttributes,
    handleDispatch,
    handleUndo,
    handleRedo,
    handleTogglePlay,
  ]);

  // Real local file import (MP4/WebM/MOV/JPG/PNG/WAV/MP3) with OPFS caching & waveform decoding
  const handleImportFiles = useCallback(
    async (files: FileList | null): Promise<MediaReference[]> => {
      if (!files || files.length === 0) return [];
      const imported: MediaReference[] = [];
      for (const file of Array.from(files)) {
        const mediaId = `imported-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const objectUrl = URL.createObjectURL(file);
        const isAudio = file.type.startsWith('audio/');
        const isImage = file.type.startsWith('image/');
        const kind: MediaReference['media_kind'] = isAudio
          ? 'audio'
          : isImage
          ? 'image'
          : 'video';

        let durationSec = 10;
        let width = 1920;
        let height = 1080;
        let waveformPeaks = generateDeterministicWaveform(file.size % 19, 140, false);

        if (kind === 'video') {
          const video = registerImportedVideo(mediaId, objectUrl);
          await new Promise<void>((resolve) => {
            const done = () => {
              if (Number.isFinite(video.duration) && video.duration > 0) {
                durationSec = video.duration;
              }
              if (video.videoWidth > 0) width = video.videoWidth;
              if (video.videoHeight > 0) height = video.videoHeight;
              resolve();
            };
            video.onloadedmetadata = done;
            video.onerror = () => resolve();
            setTimeout(done, 1500);
          });
        } else if (kind === 'image') {
          const img = registerImportedImage(mediaId, objectUrl);
          await new Promise<void>((resolve) => {
            img.onload = () => {
              width = img.naturalWidth || 1920;
              height = img.naturalHeight || 1080;
              resolve();
            };
            img.onerror = () => resolve();
          });
        } else if (kind === 'audio') {
          const ab = await file.arrayBuffer();
          const decoded = await decodeImportedAudioFile(mediaId, ab);
          if (decoded) {
            durationSec = decoded.durationSec;
            waveformPeaks = decoded.waveformPeaks;
          }
        }

        // Persist imported media blob to OPFS / IndexedDB cache
        void projectStorage.saveMediaBlob(mediaId, file, 'media');

        const newMedia: MediaReference = {
          OTIO_SCHEMA: 'ExternalReference.1',
          id: mediaId,
          name: file.name.replace(/\.[^/.]+$/, ''),
          target_url: objectUrl,
          proxy_url: objectUrl,
          available_range: timeRange(
            zeroTime(fps),
            rationalTime(Math.max(fps * 2, Math.round(durationSec * fps)), fps)
          ),
          media_kind: kind,
          width,
          height,
          fps,
          waveformPeaks,
          binFolder: isAudio ? 'Audio' : isImage ? 'Graphics' : 'Footage',
          fileSizeBytes: file.size,
          opfsKey: mediaId,
          metadata: { mimeType: file.type },
        };

        handleDispatch({ type: 'ADD_MEDIA_TO_BIN', media: newMedia });
        imported.push(newMedia);
      }
      return imported;
    },
    [fps, handleDispatch]
  );

  const store = storeRef.current!;
  const canUndo = store.canUndo();
  const canRedo = store.canRedo();

  return (
    <div
      data-mode={mode}
      data-playing={isPlaying ? 'true' : 'false'}
      className="h-screen w-screen flex flex-col bg-[#13151a] text-[#e6e8ee] overflow-hidden"
    >
      {/* UNIFIED DUAL-MODE TOP BAR (Shared Mode Switcher, Playhead Timecode, Undo/Redo & Export) */}
      <header className="h-[50px] shrink-0 bg-[#1a1c22] border-b border-[#272b36] px-3 sm:px-4 flex items-center justify-between gap-2 z-30">
        {/* Left Zone: Project Title (Simple) or Pro Menu + Title */}
        <div className="flex items-center gap-3 min-w-0">
          {!isMobileViewport && mode === 'pro' ? (
            <div className="flex items-center gap-3 text-xs text-[#c5ccdc] shrink-0">
              <button
                type="button"
                onClick={() => setShowOtioModal(true)}
                className="hover:text-white transition-colors whitespace-nowrap"
              >
                File
              </button>
              <button
                type="button"
                onClick={handleUndo}
                className="hover:text-white transition-colors whitespace-nowrap"
              >
                Edit
              </button>
              <button
                type="button"
                onClick={() =>
                  handleDispatch({
                    type: 'ADD_MARKER',
                    name: `Mark ${timeline.metadata['cutcraft.markers'].length + 1}`,
                    frame: playheadFrame,
                  })
                }
                className="hover:text-white transition-colors whitespace-nowrap"
              >
                Mark
              </button>
              <button
                type="button"
                onClick={() => handleDispatch({ type: 'ADD_TRACK', kind: 'Video' })}
                className="hover:text-white transition-colors whitespace-nowrap"
              >
                Timeline
              </button>
              <button
                type="button"
                onClick={() => setShowExportModal(true)}
                className="hover:text-white transition-colors whitespace-nowrap"
              >
                Export
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="text-sm sm:text-[15px] font-semibold text-white tracking-tight truncate">
                {isMobileViewport
                  ? timeline.name
                  : `${timeline.name} (${mode === 'simple' ? 'Simple Mode' : 'Pro Mode'})`}
              </h1>
            </div>
          )}
        </div>

        {/* Center Zone: Unified Simple | Pro Mode Switcher + Shared Playhead Timecode */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div
            role="tablist"
            aria-label="Workspace Mode Switcher"
            className="inline-flex items-center rounded-lg bg-[#111318] border border-[#2d3240] p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'simple'}
              onClick={() => setMode('simple')}
              className={`px-3 sm:px-4 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                mode === 'simple'
                  ? 'bg-[#4b5160] text-white shadow-xs'
                  : 'text-[#8e97ab] hover:text-white'
              }`}
            >
              Simple
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'pro'}
              onClick={() => setMode('pro')}
              className={`px-3 sm:px-4 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                mode === 'pro'
                  ? 'bg-[#3b82f6] text-white shadow-xs'
                  : 'text-[#8e97ab] hover:text-white'
              }`}
            >
              Pro
            </button>
          </div>

          {!isMobileViewport && (
            <span
              data-testid="shared-timecode"
              className="hidden md:inline-block font-mono-tabular text-xs font-medium text-[#b9c2d6] px-2 py-1 rounded bg-[#12141a] border border-[#252a36]"
            >
              {toTimecode(rationalTime(playheadFrame, fps))}
            </span>
          )}
        </div>

        {/* Right Zone: OTIO/Rust Handoff, PWA Install, Unified Undo/Redo & Export CTA */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {!isMobileViewport && (
            <button
              type="button"
              onClick={() => setShowOtioModal(true)}
              aria-label="Open OTIO and Native Rust Handoff"
              title="OpenTimelineIO (.otio) & Rust Native Handoff"
              className="inline-flex items-center gap-1.5 rounded-md border border-[#2f3545] bg-[#212530] hover:bg-[#2b3040] px-2.5 py-1.5 text-xs font-medium text-[#cfd6e6] transition-colors whitespace-nowrap"
            >
              <FileJson className="w-3.5 h-3.5 text-blue-400" />
              <span className="hidden lg:inline">OTIO / Rust</span>
            </button>
          )}

          <PWAInstallButton compact={isMobileViewport} />

          <button
            type="button"
            onClick={handleUndo}
            disabled={!canUndo}
            aria-label="Undo"
            title={canUndo ? `Undo (${store.getLastActionLabel()})` : 'Nothing to undo'}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-[#d4dae8] hover:bg-[#272c38] disabled:opacity-35 transition-colors whitespace-nowrap"
          >
            <Undo2 className="w-4 h-4" />
            <span className="hidden sm:inline">Undo</span>
          </button>

          <button
            type="button"
            onClick={handleRedo}
            disabled={!canRedo}
            aria-label="Redo"
            title="Redo"
            className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-[#d4dae8] hover:bg-[#272c38] disabled:opacity-35 transition-colors whitespace-nowrap"
          >
            <Redo2 className="w-4 h-4" />
            <span className="hidden sm:inline">Redo</span>
          </button>

          <button
            type="button"
            onClick={() => setShowExportModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] px-3 sm:px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 sm:hidden" />
            <span>Export</span>
          </button>
        </div>
      </header>

      {/* ACTIVE WORKSPACE SHELL OVER SINGLE CANONICAL OTIO TIMELINE */}
      <main className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {isMobileViewport ? (
          <MobileWorkspace
            mode={mode}
            timeline={timeline}
            playheadFrame={playheadFrame}
            isPlaying={isPlaying}
            selectedClipId={selectedClipId}
            copiedAttributes={copiedAttributes}
            onCopyAttributes={handleCopyAttributes}
            onSelectClip={setSelectedClipId}
            onSeekFrame={handleSeekFrame}
            onTogglePlay={handleTogglePlay}
            onDispatch={handleDispatch}
            onImportFiles={handleImportFiles}
            onOpenExport={() => setShowExportModal(true)}
          />
        ) : mode === 'simple' ? (
          <SimpleWorkspace
            timeline={timeline}
            playheadFrame={playheadFrame}
            isPlaying={isPlaying}
            selectedClipId={selectedClipId}
            copiedAttributes={copiedAttributes}
            onCopyAttributes={handleCopyAttributes}
            onSelectClip={setSelectedClipId}
            onSeekFrame={handleSeekFrame}
            onTogglePlay={handleTogglePlay}
            onDispatch={handleDispatch}
            onImportFiles={handleImportFiles}
            onOpenExport={() => setShowExportModal(true)}
          />
        ) : (
          <ProWorkspace
            timeline={timeline}
            playheadFrame={playheadFrame}
            isPlaying={isPlaying}
            selectedClipId={selectedClipId}
            copiedAttributes={copiedAttributes}
            onCopyAttributes={handleCopyAttributes}
            activeTool={activeTool}
            onChangeTool={setActiveTool}
            onSelectClip={setSelectedClipId}
            onSeekFrame={handleSeekFrame}
            onTogglePlay={handleTogglePlay}
            onDispatch={handleDispatch}
            onImportFiles={(files) => void handleImportFiles(files)}
            onOpenOtioModal={() => setShowOtioModal(true)}
          />
        )}
      </main>

      {/* MODALS & PWA OFFLINE INDICATOR */}
      {showExportModal && (
        <ExportModal
          timeline={timeline}
          onClose={() => setShowExportModal(false)}
        />
      )}

      {showOtioModal && (
        <OtioNativeModal
          timeline={timeline}
          storageBackend={storageBackend}
          onImportTimeline={(tl) => handleDispatch({ type: 'REPLACE_TIMELINE', timeline: tl })}
          onImportSrt={(segments) => handleDispatch({ type: 'IMPORT_SRT_CAPTIONS', segments })}
          onClose={() => setShowOtioModal(false)}
        />
      )}

      <OfflineIndicator />
    </div>
  );
}
