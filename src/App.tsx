import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  FileJson,
  FilePlus2,
  FolderOpen,
  Redo2,
  Undo2,
} from 'lucide-react';
import { ClipAttributeSnapshot, CommandStore, EditCommand } from './core/commandStore';
import {
  AspectRatioPreset,
  MediaReference,
  OtioClip,
  OtioTimeline,
  cloneTimeline,
  findClipById,
  getTimelineDuration,
  getTimelineTracks,
} from './core/otioSchema';
import { SHORTCUT_PROFILES, ShortcutProfileId } from './core/presetRegistry';
import { rationalTime, timeRange, toTimecode, zeroTime } from './core/rationalTime';
import {
  createBlankTimeline,
  createSeedTimeline,
  generateDeterministicWaveform,
} from './core/seedProject';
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
import { ProjectManagerModal } from './components/ProjectManagerModal';
import { ProEditTool, ProWorkspace } from './components/ProWorkspace';
import { SimpleWorkspace } from './components/SimpleWorkspace';

const ACTIVE_PROJECT_KEY = 'ntkcutstudio.activeProjectId';

async function rehydrateTimelineMedia(tl: OtioTimeline): Promise<void> {
  const bin = tl.metadata['cutcraft.mediaBin'] || [];
  await Promise.all(
    bin.map(async (media) => {
      if (!media.opfsKey) return;
      try {
        const blob = await projectStorage.loadMediaBlob(media.opfsKey, 'media');
        if (!blob) return;
        const objectUrl = URL.createObjectURL(blob);
        media.target_url = objectUrl;
        media.proxy_url = objectUrl;
        if (media.media_kind === 'video') {
          registerImportedVideo(media.id, objectUrl);
        } else if (media.media_kind === 'image') {
          registerImportedImage(media.id, objectUrl);
        } else if (media.media_kind === 'audio') {
          const ab = await blob.arrayBuffer();
          await decodeImportedAudioFile(media.id, ab);
        }
      } catch {
        // Ignore missing blob
      }
    })
  );
}

function pickInitialSelectedClipId(tl: OtioTimeline): string | null {
  const tracks = getTimelineTracks(tl);
  const v1 =
    tracks.find((t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V1') ||
    tracks.find((t) => t.kind === 'Video');
  const firstVideoClip = v1?.children.find((c) => c.OTIO_SCHEMA === 'Clip.2');
  if (firstVideoClip && firstVideoClip.OTIO_SCHEMA === 'Clip.2') {
    return firstVideoClip.id;
  }
  for (const t of tracks) {
    const c = t.children.find((ch) => ch.OTIO_SCHEMA === 'Clip.2');
    if (c && c.OTIO_SCHEMA === 'Clip.2') return c.id;
  }
  return null;
}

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
  const [showProjectsModal, setShowProjectsModal] = useState<boolean>(false);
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
      try {
        localStorage.setItem(ACTIVE_PROJECT_KEY, next.id);
      } catch {
        // Ignore private browsing quota errors
      }
      void projectStorage.saveProject(next);
    });
    return unsub;
  }, []);

  // Initialize OPFS / IndexedDB storage and load last active project if present
  useEffect(() => {
    let active = true;
    void projectStorage.initialize().then(async (backend) => {
      if (!active) return;
      setStorageBackend(backend);
      let activeId = 'proj-epic-vlog-01';
      try {
        const storedId = localStorage.getItem(ACTIVE_PROJECT_KEY);
        if (storedId) activeId = storedId;
      } catch {
        // Ignore storage errors
      }
      const saved =
        (await projectStorage.loadProject(activeId)) ||
        (activeId !== 'proj-epic-vlog-01'
          ? await projectStorage.loadProject('proj-epic-vlog-01')
          : null);
      if (active && saved) {
        await rehydrateTimelineMedia(saved);
        storeRef.current?.apply({ type: 'REPLACE_TIMELINE', timeline: saved });
        setSelectedClipId(pickInitialSelectedClipId(saved));
        const dur = getTimelineDuration(saved).value;
        setPlayheadFrame(dur > 150 ? 150 : 0);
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

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, fps, totalDuration.value]);

  const handleDispatch = useCallback((cmd: EditCommand): boolean => {
    return Boolean(storeRef.current?.apply(cmd));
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

  // Project Management Handlers
  const handleCreateBlankProject = useCallback(
    (opts: {
      name: string;
      aspectRatio: AspectRatioPreset;
      fps: number;
      includeStockBin: boolean;
    }) => {
      audioEngine.pause();
      setIsPlaying(false);
      const blank = createBlankTimeline(opts);
      handleDispatch({ type: 'REPLACE_TIMELINE', timeline: blank });
      setSelectedClipId(null);
      setPlayheadFrame(0);
      audioEngine.seek(0);
    },
    [handleDispatch]
  );

  const handleLoadDemoProject = useCallback(() => {
    audioEngine.pause();
    setIsPlaying(false);
    const demo = createSeedTimeline();
    handleDispatch({ type: 'REPLACE_TIMELINE', timeline: demo });
    setSelectedClipId('clip-main-01');
    setPlayheadFrame(150);
    audioEngine.seek(150 / demo.metadata['cutcraft.settings'].fps);
  }, [handleDispatch]);

  const handleOpenProject = useCallback(
    async (projectId: string) => {
      const loaded = await projectStorage.loadProject(projectId);
      if (!loaded) return;
      audioEngine.pause();
      setIsPlaying(false);
      await rehydrateTimelineMedia(loaded);
      handleDispatch({ type: 'REPLACE_TIMELINE', timeline: loaded });
      setSelectedClipId(pickInitialSelectedClipId(loaded));
      const dur = getTimelineDuration(loaded).value;
      const nextFrame = dur > 150 ? 150 : 0;
      setPlayheadFrame(nextFrame);
      audioEngine.seek(nextFrame / loaded.metadata['cutcraft.settings'].fps);
    },
    [handleDispatch]
  );

  const handleDuplicateProject = useCallback(
    async (projectId: string) => {
      const base =
        projectId === timeline.id
          ? cloneTimeline(timeline)
          : await projectStorage.loadProject(projectId);
      if (!base) return;
      const copy = cloneTimeline(base);
      copy.id = `proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      copy.name = `${base.name} (Copy)`;
      await projectStorage.saveProject(copy);
    },
    [timeline]
  );

  const handleDeleteProject = useCallback(async (projectId: string) => {
    await projectStorage.deleteProject(projectId);
  }, []);

  const handleRenameCurrentProject = useCallback(
    (newName: string) => {
      handleDispatch({ type: 'UPDATE_SETTINGS', patch: { name: newName } });
    },
    [handleDispatch]
  );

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

      // Delete / Backspace removes selected clip cleanly on its actual track
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedClipId) {
        const found = findClipById(timeline, selectedClipId);
        if (found) {
          e.preventDefault();
          const ok = handleDispatch({
            type: 'REMOVE_CLIP',
            trackId: found.track.id,
            clipId: found.clip.id,
            ripple: found.track.metadata['cutcraft.track'].code === 'V1',
            enforceSyncLock: true,
          });
          if (ok) {
            setSelectedClipId(null);
          }
        }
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

  // Real local file import (MP4/WebM/MOV/JPG/PNG/WAV/MP3) with OPFS caching & auto-placement on blank timelines
  const handleImportFiles = useCallback(
    async (files: FileList | null): Promise<MediaReference[]> => {
      if (!files || files.length === 0) return [];
      const currentTl = storeRef.current?.getState();
      const tracks = currentTl ? getTimelineTracks(currentTl) : [];
      const v1 =
        tracks.find((t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V1') ||
        tracks.find((t) => t.kind === 'Video');
      const a1 =
        tracks.find((t) => t.kind === 'Audio' && t.metadata['cutcraft.track'].code === 'A1') ||
        tracks.find((t) => t.kind === 'Audio');
      const v1WasEmpty = Boolean(v1 && !v1.children.some((c) => c.OTIO_SCHEMA === 'Clip.2'));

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

        let durationSec = isImage ? 5 : 10;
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
            video.addEventListener('loadedmetadata', done, { once: true });
            video.addEventListener('error', () => resolve(), { once: true });
            setTimeout(done, 1500);
          });
        } else if (kind === 'image') {
          const img = registerImportedImage(mediaId, objectUrl);
          await new Promise<void>((resolve) => {
            const done = () => {
              width = img.naturalWidth || 1920;
              height = img.naturalHeight || 1080;
              resolve();
            };
            if (img.complete && img.naturalWidth > 0) {
              done();
            } else {
              img.addEventListener('load', done, { once: true });
              img.addEventListener('error', () => resolve(), { once: true });
            }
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

        // If starting on a blank project, auto-place imported media straight onto the timeline
        if (v1WasEmpty) {
          if (kind === 'audio' && a1) {
            handleDispatch({
              type: 'ADD_CLIP',
              trackId: a1.id,
              media: newMedia,
              role: 'music',
            });
          } else if (kind !== 'audio' && v1) {
            handleDispatch({
              type: 'ADD_CLIP',
              trackId: v1.id,
              media: newMedia,
              role: 'primary',
            });
          }
        }
      }

      if (v1WasEmpty && imported.length > 0 && storeRef.current) {
        const updated = storeRef.current.getState();
        const firstId = pickInitialSelectedClipId(updated);
        if (firstId) setSelectedClipId(firstId);
        setPlayheadFrame(0);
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
      {/* UNIFIED DUAL-MODE TOP BAR (Projects/New, Mode Switcher, Playhead Timecode, Undo/Redo & Export) */}
      <header className="h-[50px] shrink-0 bg-[#1a1c22] border-b border-[#272b36] px-2.5 sm:px-4 flex items-center justify-between gap-2 z-30">
        {/* Left Zone: Projects / New Project + Project Title or Pro Quick Actions */}
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setShowProjectsModal(true)}
            aria-label="Projects and New Project"
            title="Start a New Project or switch saved projects"
            className="inline-flex items-center gap-1.5 rounded-md border border-[#32394a] bg-[#222733] hover:bg-[#2c3344] px-2 sm:px-2.5 py-1.5 text-xs font-medium text-zinc-100 transition-colors shrink-0 whitespace-nowrap"
          >
            <FolderOpen className="w-3.5 h-3.5 text-blue-400" />
            <span className="hidden sm:inline">Projects</span>
          </button>

          {!isMobileViewport && (
            <button
              type="button"
              onClick={() => setShowProjectsModal(true)}
              aria-label="New Project"
              title="Create a blank project"
              className="hidden lg:inline-flex items-center gap-1 rounded-md border border-blue-500/40 bg-blue-500/15 hover:bg-blue-500/25 px-2 py-1.5 text-xs font-semibold text-blue-200 transition-colors shrink-0 whitespace-nowrap"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              <span>New</span>
            </button>
          )}

          {!isMobileViewport && mode === 'pro' ? (
            <div className="flex items-center gap-2.5 text-xs text-[#c5ccdc] min-w-0">
              <span className="truncate font-semibold text-white max-w-[150px] xl:max-w-[200px]">
                {timeline.name}
              </span>
              <span className="text-zinc-600 hidden xl:inline">|</span>
              <button
                type="button"
                onClick={() =>
                  handleDispatch({
                    type: 'ADD_MARKER',
                    name: `Mark ${timeline.metadata['cutcraft.markers'].length + 1}`,
                    frame: playheadFrame,
                  })
                }
                className="hidden xl:inline hover:text-white transition-colors whitespace-nowrap"
              >
                + Mark
              </button>
              <button
                type="button"
                onClick={() => handleDispatch({ type: 'ADD_TRACK', kind: 'Video' })}
                className="hidden xl:inline hover:text-white transition-colors whitespace-nowrap"
              >
                + Video Track
              </button>
            </div>
          ) : (
            <h1 className="text-xs sm:text-[14px] font-semibold text-white tracking-tight truncate">
              {isMobileViewport
                ? timeline.name
                : `${timeline.name} (${mode === 'simple' ? 'Simple' : 'Pro'})`}
            </h1>
          )}
        </div>

        {/* Center Zone: Unified Simple | Pro Mode Switcher + Shared Playhead Timecode */}
        <div className="flex items-center gap-2 shrink-0">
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
              className={`px-2.5 sm:px-3.5 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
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
              className={`px-2.5 sm:px-3.5 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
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
        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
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
            className="inline-flex items-center gap-1 rounded-md px-1.5 sm:px-2 py-1.5 text-xs font-medium text-[#d4dae8] hover:bg-[#272c38] disabled:opacity-35 transition-colors whitespace-nowrap"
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
            className="inline-flex items-center gap-1 rounded-md px-1.5 sm:px-2 py-1.5 text-xs font-medium text-[#d4dae8] hover:bg-[#272c38] disabled:opacity-35 transition-colors whitespace-nowrap"
          >
            <Redo2 className="w-4 h-4" />
            <span className="hidden sm:inline">Redo</span>
          </button>

          <button
            type="button"
            onClick={() => setShowExportModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] px-2.5 sm:px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors whitespace-nowrap shrink-0"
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
      <ProjectManagerModal
        open={showProjectsModal}
        currentTimeline={timeline}
        onClose={() => setShowProjectsModal(false)}
        onCreateBlankProject={handleCreateBlankProject}
        onLoadDemoProject={handleLoadDemoProject}
        onOpenProject={handleOpenProject}
        onDuplicateProject={handleDuplicateProject}
        onDeleteProject={handleDeleteProject}
        onRenameCurrentProject={handleRenameCurrentProject}
        onOpenOtioExport={() => setShowOtioModal(true)}
      />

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

