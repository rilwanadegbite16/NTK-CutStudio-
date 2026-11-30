import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  FolderOpen,
  GripVertical,
  ImagePlus,
  LayoutGrid,
  Music,
  Palette,
  RotateCcw,
  Shuffle,
  Sliders,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import { EditCommand } from '../core/commandStore';
import {
  AspectRatioPreset,
  MediaReference,
  OtioTimeline,
  findClipById,
} from '../core/otioSchema';
import {
  CollageLayout,
  SLIDESHOW_THEMES,
  SlideshowConfig,
  SlideshowFramingMode,
  SlideshowSlideItem,
  SlideshowThemeId,
  computeSlideDurationsFrames,
  createDefaultSlideshowConfig,
} from '../core/slideshow';
import { getMediaThumbnailDataUrl } from '../engine/syntheticFootage';

interface SlideshowCreatorProps {
  timeline: OtioTimeline;
  onDispatch: (cmd: EditCommand) => void;
  onImportFiles: (files: FileList | null) => Promise<MediaReference[]>;
  onOpenExport: () => void;
  compact?: boolean;
}

type WizardStep = 1 | 2 | 3 | 4;

const STEP_META: Array<{ step: WizardStep; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { step: 1, label: 'Photos', icon: ImagePlus },
  { step: 2, label: 'Theme', icon: Palette },
  { step: 3, label: 'Music', icon: Music },
  { step: 4, label: 'Export', icon: Sliders },
];

export const SlideshowCreator: React.FC<SlideshowCreatorProps> = ({
  timeline,
  onDispatch,
  onImportFiles,
  onOpenExport,
  compact = false,
}) => {
  const settings = timeline.metadata['cutcraft.settings'];
  const mediaBin = timeline.metadata['cutcraft.mediaBin'];
  const savedConfig = timeline.metadata['ntkcutstudio.slideshow'] as SlideshowConfig | undefined;

  const [step, setStep] = useState<WizardStep>(1);
  const [config, setConfig] = useState<SlideshowConfig>(() =>
    savedConfig
      ? JSON.parse(JSON.stringify(savedConfig))
      : createDefaultSlideshowConfig(mediaBin, settings.aspectRatio)
  );
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  // Sync directory upload attribute safely without TS JSX complaint
  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute('webkitdirectory', '');
      folderInputRef.current.setAttribute('directory', '');
    }
  }, [step]);

  // Keep local config synced if Undo/Redo restores an earlier slideshow snapshot
  useEffect(() => {
    if (savedConfig) {
      setConfig(JSON.parse(JSON.stringify(savedConfig)));
    }
  }, [savedConfig]);

  const visualMedia = useMemo(
    () => mediaBin.filter((m) => m.media_kind === 'video' || m.media_kind === 'image'),
    [mediaBin]
  );
  const audioMedia = useMemo(
    () => mediaBin.filter((m) => m.media_kind === 'audio'),
    [mediaBin]
  );

  // Compute exact total slideshow duration preview
  const estimatedDurationSec = useMemo(() => {
    const musicRef = config.musicMediaId
      ? audioMedia.find((a) => a.id === config.musicMediaId) || null
      : null;
    const durs = computeSlideDurationsFrames(
      config.slides,
      config,
      musicRef ? musicRef.available_range.duration.value : null,
      settings.fps
    );
    const totalFrames = durs.reduce((acc, f) => acc + f, 0);
    return totalFrames / Math.max(1, settings.fps);
  }, [config, audioMedia, settings.fps]);

  const commitSlideshow = (nextCfg: SlideshowConfig, note?: string) => {
    setConfig(nextCfg);
    if (nextCfg.slides.length > 0) {
      onDispatch({ type: 'APPLY_SLIDESHOW', config: nextCfg });
      if (note) setStatusNote(note);
    }
  };

  const handleImportPhotos = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const imported = await onImportFiles(files);
    const visuals = imported.filter((m) => m.media_kind === 'image' || m.media_kind === 'video');
    const audios = imported.filter((m) => m.media_kind === 'audio');

    const newSlides: SlideshowSlideItem[] = visuals.map((m, idx) => ({
      id: `slide-${Date.now()}-${idx}`,
      clipId: `slide-clip-${Date.now()}-${idx}`,
      media: m,
      collageLayout: 'single',
    }));

    const nextCfg: SlideshowConfig = {
      ...config,
      slides: [...config.slides, ...newSlides],
      musicMediaId: audios[0]?.id || config.musicMediaId,
    };
    commitSlideshow(
      nextCfg,
      `Added ${visuals.length} photo/clip${visuals.length === 1 ? '' : 's'} to slideshow.`
    );
  };

  const handleAddFromBin = (media: MediaReference) => {
    const uid = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const nextCfg: SlideshowConfig = {
      ...config,
      slides: [
        ...config.slides,
        {
          id: `slide-${uid}`,
          clipId: `slide-clip-${uid}`,
          media,
          collageLayout: 'single',
        },
      ],
    };
    commitSlideshow(nextCfg, `Added "${media.name.replace(/_/g, ' ')}" as a new slide.`);
  };

  const handleMoveSlide = (from: number, to: number) => {
    if (to < 0 || to >= config.slides.length || from === to) return;
    const copy = [...config.slides];
    const [moved] = copy.splice(from, 1);
    copy.splice(to, 0, moved);
    commitSlideshow({ ...config, slides: copy }, 'Reordered slides.');
  };

  const handleRemoveSlide = (idx: number) => {
    const copy = config.slides.filter((_, i) => i !== idx);
    setConfig({ ...config, slides: copy });
    if (copy.length > 0) {
      onDispatch({ type: 'APPLY_SLIDESHOW', config: { ...config, slides: copy } });
    }
  };

  const handleShuffleSlides = () => {
    if (config.slides.length < 2) return;
    const copy = [...config.slides];
    // Deterministic rotate-shuffle seeded by config.seed so it feels fresh every click
    const nextSeed = config.seed + 7;
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.abs((nextSeed * (i + 3) * 17) % (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    commitSlideshow({ ...config, seed: nextSeed, slides: copy }, 'Shuffled slide order.');
  };

  const handleCreateCollage = (layout: CollageLayout) => {
    const needed = layout === 'grid-2up' ? 2 : layout === 'grid-3up' ? 3 : 4;
    if (config.slides.length < 2) {
      setStatusNote('Add at least 2 photos to create a Collage block.');
      return;
    }
    const takeCount = Math.min(needed, config.slides.length);
    const chosen = config.slides.slice(0, takeCount);
    const rest = config.slides.slice(takeCount);
    const extraMedia = chosen.slice(1).map((s) => s.media);

    // Pad with visualMedia if user selected 3-up/4-up with fewer slides
    while (extraMedia.length < needed - 1 && visualMedia.length > 0) {
      extraMedia.push(visualMedia[extraMedia.length % visualMedia.length]);
    }

    const collageSlide: SlideshowSlideItem = {
      ...chosen[0],
      collageLayout: layout,
      collageMedia: extraMedia,
    };
    const nextCfg: SlideshowConfig = {
      ...config,
      slides: [collageSlide, ...rest],
    };
    commitSlideshow(
      nextCfg,
      `Grouped ${needed} photos into a ${layout.replace('grid-', '').toUpperCase()} Collage slide.`
    );
  };

  const handleSelectTheme = (themeId: SlideshowThemeId) => {
    const theme = SLIDESHOW_THEMES[themeId];
    const nextCfg: SlideshowConfig = {
      ...config,
      themeId,
      slideDurationSec: theme.defaultSlideSec,
      beatIntervalSec: theme.beatIntervalSec,
    };
    commitSlideshow(nextCfg, `Applied "${theme.name}" theme (Pro edits preserved).`);
  };

  const handleSurpriseMe = () => {
    const themeKeys = Object.keys(SLIDESHOW_THEMES) as SlideshowThemeId[];
    const nextSeed = config.seed + 1;
    const nextThemeId = themeKeys[nextSeed % themeKeys.length];
    const nextCfg: SlideshowConfig = {
      ...config,
      seed: nextSeed,
      themeId: nextThemeId,
    };
    commitSlideshow(
      nextCfg,
      `Re-rolled Ken Burns motion & transitions (${SLIDESHOW_THEMES[nextThemeId].name}).`
    );
  };

  const proCustomizedCount = useMemo(() => {
    let count = 0;
    for (const s of config.slides) {
      const found = findClipById(timeline, s.clipId);
      if (found?.clip.metadata['cutcraft.pro'].hasProEdits) count += 1;
    }
    return count;
  }, [config.slides, timeline]);

  return (
    <div className="flex flex-col gap-3 text-[#e5e8f0]" data-testid="slideshow-creator">
      {/* Header & Stepper */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-white">Guided Slideshow Creator</h2>
            <p className="text-[10px] text-[#8d96aa]">
              Build a music slideshow in 4 easy steps — edits stay 100% Pro-compatible.
            </p>
          </div>
          <span className="font-mono-tabular text-[10px] px-1.5 py-0.5 rounded bg-[#131720] border border-[#2a3142] text-blue-300 shrink-0">
            {config.slides.length} slides · {estimatedDurationSec.toFixed(1)}s
          </span>
        </div>

        {/* 4-Step Plain-Language Stepper */}
        <div className="grid grid-cols-4 gap-1 bg-[#12141a] p-1 rounded-lg border border-[#272c38]">
          {STEP_META.map(({ step: sNum, label, icon: Icon }) => {
            const active = step === sNum;
            return (
              <button
                key={sNum}
                type="button"
                onClick={() => setStep(sNum)}
                className={`flex flex-col items-center justify-center py-1.5 px-1 rounded-md text-[10px] font-medium transition-colors ${
                  active
                    ? 'bg-[#3563a8] text-white'
                    : 'text-[#8c96ab] hover:text-white hover:bg-[#1e222d]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 mb-0.5" />
                <span>
                  {sNum}. {label}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Zero-Data-Loss Pro Preservation Banner */}
      {proCustomizedCount > 0 && (
        <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[10px] text-amber-200 flex items-center justify-between gap-2">
          <span>
            {proCustomizedCount} slide{proCustomizedCount > 1 ? 's' : ''} customized in Pro Mode (protected on theme changes)
          </span>
        </div>
      )}

      {/* STEP 1: ADD PHOTOS, REORDER, SHUFFLE & COLLAGE */}
      {step === 1 && (
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 gap-1.5">
            <label className="min-h-[38px] rounded-lg bg-blue-600 hover:bg-blue-500 px-2.5 py-1.5 flex items-center justify-center gap-1.5 text-[11px] font-semibold text-white cursor-pointer transition-colors">
              <ImagePlus className="w-3.5 h-3.5" />
              <span>Add Photos</span>
              <input
                type="file"
                accept="image/*,video/*"
                multiple
                onChange={(e) => void handleImportPhotos(e.target.files)}
                className="hidden"
                aria-label="Import multiple slideshow photos or videos"
              />
            </label>
            <label className="min-h-[38px] rounded-lg bg-[#242936] hover:bg-[#2d3344] border border-[#343b4e] px-2.5 py-1.5 flex items-center justify-center gap-1.5 text-[11px] font-medium text-[#dce2f0] cursor-pointer transition-colors">
              <FolderOpen className="w-3.5 h-3.5 text-blue-400" />
              <span>Add Folder</span>
              <input
                ref={folderInputRef}
                type="file"
                accept="image/*,video/*"
                multiple
                onChange={(e) => void handleImportPhotos(e.target.files)}
                className="hidden"
                aria-label="Import folder of photos"
              />
            </label>
          </div>

          {/* Quick Actions: Shuffle + Collage Multi-Photo Grid */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleShuffleSlides}
              className="inline-flex items-center gap-1 rounded-md bg-[#232733] hover:bg-[#2d3242] border border-[#32384a] px-2 py-1 text-[10px] font-medium text-[#d4dae8]"
            >
              <Shuffle className="w-3 h-3 text-blue-400" />
              <span>Shuffle</span>
            </button>
            <button
              type="button"
              onClick={() => handleCreateCollage('grid-2up')}
              className="inline-flex items-center gap-1 rounded-md bg-[#232733] hover:bg-[#2d3242] border border-[#32384a] px-2 py-1 text-[10px] font-medium text-[#d4dae8]"
              title="Combine top 2 photos into a single 2-Up split collage slide"
            >
              <LayoutGrid className="w-3 h-3 text-purple-400" />
              <span>2-Up Collage</span>
            </button>
            <button
              type="button"
              onClick={() => handleCreateCollage('grid-3up')}
              className="inline-flex items-center gap-1 rounded-md bg-[#232733] hover:bg-[#2d3242] border border-[#32384a] px-2 py-1 text-[10px] font-medium text-[#d4dae8]"
              title="Combine top 3 photos into a 3-Up Story collage slide"
            >
              <LayoutGrid className="w-3 h-3 text-purple-400" />
              <span>3-Up</span>
            </button>
            <button
              type="button"
              onClick={() => handleCreateCollage('grid-4up')}
              className="inline-flex items-center gap-1 rounded-md bg-[#232733] hover:bg-[#2d3242] border border-[#32384a] px-2 py-1 text-[10px] font-medium text-[#d4dae8]"
              title="Combine top 4 photos into a 2x2 Grid collage slide"
            >
              <LayoutGrid className="w-3 h-3 text-purple-400" />
              <span>4-Up Grid</span>
            </button>
          </div>

          {/* Ordered Slide List (Drag + Up/Down + Edited in Pro badge + Reset Slide to Theme) */}
          <div className="space-y-1.5 max-h-[220px] overflow-y-auto pr-0.5">
            {config.slides.map((slide, idx) => {
              const found = findClipById(timeline, slide.clipId);
              const isProEdited = Boolean(found?.clip.metadata['cutcraft.pro'].hasProEdits);
              const thumb = getMediaThumbnailDataUrl(slide.media);
              return (
                <div
                  key={slide.id}
                  draggable
                  onDragStart={() => setDragIdx(idx)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (dragIdx !== null && dragIdx !== idx) {
                      handleMoveSlide(dragIdx, idx);
                    }
                    setDragIdx(null);
                  }}
                  className="rounded-lg bg-[#222631] border border-[#2f3545] p-1.5 flex items-center gap-2"
                >
                  <GripVertical className="w-3.5 h-3.5 text-[#6d778c] shrink-0 cursor-grab" />
                  <div className="w-11 h-7 rounded overflow-hidden bg-[#12141a] shrink-0 border border-[#343b4d]">
                    {thumb && (
                      <img
                        src={thumb}
                        alt={slide.media.name}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1">
                      <span className="text-[11px] font-medium text-white truncate">
                        {idx + 1}. {slide.media.name.replace(/_/g, ' ')}
                      </span>
                      {slide.collageLayout !== 'single' && (
                        <span className="shrink-0 rounded bg-purple-500/20 border border-purple-400/40 px-1 text-[9px] font-semibold text-purple-200">
                          {slide.collageLayout.replace('grid-', '').toUpperCase()}
                        </span>
                      )}
                    </div>
                    {isProEdited && (
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="text-[9px] font-semibold text-amber-300">Edited in Pro</span>
                        <button
                          type="button"
                          onClick={() => {
                            onDispatch({ type: 'RESET_SLIDE_TO_THEME', clipId: slide.clipId });
                            setStatusNote(`Reset slide ${idx + 1} back to active theme.`);
                          }}
                          className="inline-flex items-center gap-0.5 text-[9px] text-amber-200 underline hover:text-white"
                        >
                          <RotateCcw className="w-2.5 h-2.5" />
                          Reset Slide to Theme
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      aria-label={`Move slide ${idx + 1} up`}
                      disabled={idx === 0}
                      onClick={() => handleMoveSlide(idx, idx - 1)}
                      className="p-1 rounded text-[#9aa4b8] hover:bg-[#2f3546] hover:text-white disabled:opacity-30"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Move slide ${idx + 1} down`}
                      disabled={idx === config.slides.length - 1}
                      onClick={() => handleMoveSlide(idx, idx + 1)}
                      className="p-1 rounded text-[#9aa4b8] hover:bg-[#2f3546] hover:text-white disabled:opacity-30"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove slide ${idx + 1}`}
                      onClick={() => handleRemoveSlide(idx)}
                      className="p-1 rounded text-[#9aa4b8] hover:bg-red-500/20 hover:text-red-300"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Quick Add from Built-In Studio Library */}
          {!compact && visualMedia.length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] text-[#8d96aa]">Or tap to add from your media library:</div>
              <div className="flex gap-1.5 overflow-x-auto pb-1">
                {visualMedia.slice(0, 6).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => handleAddFromBin(m)}
                    title={`Add ${m.name} to slideshow`}
                    className="w-14 h-9 rounded overflow-hidden border border-[#303647] hover:border-blue-400 shrink-0 bg-[#12141a]"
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
            </div>
          )}

          <button
            type="button"
            onClick={() => setStep(2)}
            className="w-full min-h-[36px] rounded-lg bg-[#2a3244] hover:bg-[#354057] text-xs font-semibold text-white transition-colors"
          >
            Next: Choose a Theme →
          </button>
        </div>
      )}

      {/* STEP 2: THEME PRESETS + SURPRISE ME RE-ROLL */}
      {step === 2 && (
        <div className="space-y-2.5">
          <div className="grid grid-cols-1 gap-1.5">
            {(Object.keys(SLIDESHOW_THEMES) as SlideshowThemeId[]).map((tid) => {
              const theme = SLIDESHOW_THEMES[tid];
              const active = config.themeId === tid;
              return (
                <button
                  key={tid}
                  type="button"
                  onClick={() => handleSelectTheme(tid)}
                  className={`w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                    active
                      ? 'border-blue-500 bg-blue-500/15'
                      : 'border-[#2f3545] bg-[#212530] hover:bg-[#282d3a]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: theme.accentHex }}
                      />
                      <span className="text-xs font-semibold text-white">{theme.name}</span>
                    </div>
                    <span className="font-mono-tabular text-[10px] text-[#98a3b8]">
                      {theme.defaultSlideSec}s / slide
                    </span>
                  </div>
                  <p className="text-[10px] text-[#99a3b8] mt-0.5 leading-snug">{theme.tagline}</p>
                </button>
              );
            })}
          </div>

          {/* Opening Title Toggle & Input */}
          <div className="rounded-lg bg-[#20242e] border border-[#2d3342] p-2.5 space-y-2">
            <label className="flex items-center justify-between text-[11px] font-medium text-[#d8deec] cursor-pointer">
              <span>Show Opening Title Card</span>
              <input
                type="checkbox"
                checked={config.includeTitleCards}
                onChange={(e) =>
                  commitSlideshow({ ...config, includeTitleCards: e.target.checked })
                }
                className="accent-blue-500"
              />
            </label>
            {config.includeTitleCards && (
              <input
                type="text"
                aria-label="Slideshow Opening Title"
                value={config.titleText}
                onChange={(e) =>
                  commitSlideshow({ ...config, titleText: e.target.value })
                }
                placeholder="Enter opening title..."
                className="w-full rounded bg-[#12151c] border border-[#2d3344] px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-blue-500"
              />
            )}
          </div>

          <button
            type="button"
            onClick={handleSurpriseMe}
            className="w-full min-h-[38px] rounded-lg bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-500 hover:to-blue-500 px-3 py-1.5 flex items-center justify-center gap-1.5 text-xs font-semibold text-white shadow-xs transition-colors"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Surprise Me — Re-roll Motion &amp; Transitions</span>
          </button>

          <button
            type="button"
            onClick={() => setStep(3)}
            className="w-full min-h-[36px] rounded-lg bg-[#2a3244] hover:bg-[#354057] text-xs font-semibold text-white transition-colors"
          >
            Next: Music &amp; Auto-Pacing →
          </button>
        </div>
      )}

      {/* STEP 3: MUSIC & AUTO-PACING */}
      {step === 3 && (
        <div className="space-y-2.5">
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[#c8d0e0]">Background Music</span>
            <select
              aria-label="Slideshow Background Music"
              value={config.musicMediaId || ''}
              onChange={(e) =>
                commitSlideshow(
                  { ...config, musicMediaId: e.target.value || null },
                  e.target.value ? 'Updated slideshow music track.' : 'Set slideshow to silent.'
                )
              }
              className="w-full rounded-lg bg-[#12151c] border border-[#2f3545] px-2.5 py-2 text-xs text-white"
            >
              <option value="">No Music (Silence)</option>
              {audioMedia.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name.replace(/_/g, ' ')} ({Math.round(a.available_range.duration.value / settings.fps)}s)
                </option>
              ))}
            </select>
          </label>

          {/* Fit Slides to Music & Beat Pacing Toggles */}
          <div className="rounded-lg bg-[#20242e] border border-[#2d3342] p-2.5 space-y-2">
            <label className="flex items-center justify-between gap-2 text-[11px] font-medium text-white cursor-pointer">
              <div>
                <div>Fit Slides to Music</div>
                <div className="text-[9px] text-[#8d97ab]">Auto-pace slides to finish with the track</div>
              </div>
              <input
                type="checkbox"
                aria-label="Fit Slides to Music"
                disabled={!config.musicMediaId}
                checked={config.fitSlidesToMusic && Boolean(config.musicMediaId)}
                onChange={(e) =>
                  commitSlideshow(
                    { ...config, fitSlidesToMusic: e.target.checked },
                    e.target.checked ? 'Slides fitted to music duration.' : 'Switched to manual slide pacing.'
                  )
                }
                className="accent-blue-500"
              />
            </label>

            <label className="flex items-center justify-between gap-2 text-[11px] font-medium text-white cursor-pointer border-t border-[#2b3040] pt-2">
              <div>
                <div>Beat-Interval Pacing</div>
                <div className="text-[9px] text-[#8d97ab]">
                  Snap cuts to {config.beatIntervalSec}s rhythm beats
                </div>
              </div>
              <input
                type="checkbox"
                aria-label="Beat-Interval Pacing"
                disabled={config.fitSlidesToMusic && Boolean(config.musicMediaId)}
                checked={config.useBeatPacing}
                onChange={(e) =>
                  commitSlideshow({ ...config, useBeatPacing: e.target.checked })
                }
                className="accent-blue-500"
              />
            </label>

            <label className="flex items-center justify-between gap-2 text-[11px] font-medium text-white cursor-pointer border-t border-[#2b3040] pt-2">
              <span>Auto-Fade Music Out at End</span>
              <input
                type="checkbox"
                aria-label="Auto-Fade Music Out"
                disabled={!config.musicMediaId}
                checked={config.autoFadeOutMusic}
                onChange={(e) =>
                  commitSlideshow({ ...config, autoFadeOutMusic: e.target.checked })
                }
                className="accent-blue-500"
              />
            </label>
          </div>

          {/* Manual Slide Length Slider */}
          <div className="rounded-lg bg-[#20242e] border border-[#2d3342] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[#c5cde0]">Slide Length</span>
              <span className="font-mono-tabular text-white font-semibold">
                {config.slideDurationSec.toFixed(1)}s
              </span>
            </div>
            <input
              type="range"
              aria-label="Slideshow Slide Length"
              min={1.5}
              max={8}
              step={0.5}
              disabled={config.fitSlidesToMusic && Boolean(config.musicMediaId)}
              value={config.slideDurationSec}
              onChange={(e) =>
                commitSlideshow({ ...config, slideDurationSec: parseFloat(e.target.value) })
              }
              className="nle-slider w-full disabled:opacity-40"
            />
          </div>

          <button
            type="button"
            onClick={() => setStep(4)}
            className="w-full min-h-[36px] rounded-lg bg-[#2a3244] hover:bg-[#354057] text-xs font-semibold text-white transition-colors"
          >
            Next: Framing &amp; Quick Export →
          </button>
        </div>
      )}

      {/* STEP 4: FRAMING & ONE-CLICK EXPORT */}
      {step === 4 && (
        <div className="space-y-2.5">
          <div className="space-y-1">
            <span className="text-[11px] font-medium text-[#c8d0e0]">Video Shape (Aspect Ratio)</span>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: '16:9', title: '16:9', sub: 'YouTube / TV' },
                  { id: '9:16', title: '9:16', sub: 'Reels / Shorts' },
                  { id: '1:1', title: '1:1', sub: 'Square Feed' },
                ] as Array<{ id: AspectRatioPreset; title: string; sub: string }>
              ).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() =>
                    commitSlideshow({ ...config, aspectRatio: r.id }, `Set framing to ${r.id}.`)
                  }
                  className={`rounded-lg border py-2 px-1.5 text-center transition-colors ${
                    config.aspectRatio === r.id
                      ? 'border-blue-500 bg-blue-500/15 text-white'
                      : 'border-[#2f3545] bg-[#20242e] text-[#9ca5ba] hover:text-white'
                  }`}
                >
                  <div className="text-xs font-semibold">{r.title}</div>
                  <div className="text-[9px] text-[#8f99ad]">{r.sub}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <span className="text-[11px] font-medium text-[#c8d0e0]">Photo Framing Style</span>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'blur-fill', label: 'Blur-Fill' },
                  { id: 'smart-crop', label: 'Smart Crop' },
                  { id: 'fit-bars', label: 'Fit Bars' },
                ] as Array<{ id: SlideshowFramingMode; label: string }>
              ).map((fm) => (
                <button
                  key={fm.id}
                  type="button"
                  onClick={() =>
                    commitSlideshow({ ...config, framingMode: fm.id }, `Framing: ${fm.label}.`)
                  }
                  className={`rounded-lg border py-2 px-1.5 text-[11px] font-medium transition-colors ${
                    config.framingMode === fm.id
                      ? 'border-blue-500 bg-blue-500/15 text-white'
                      : 'border-[#2f3545] bg-[#20242e] text-[#9ca5ba] hover:text-white'
                  }`}
                >
                  {fm.label}
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-lg bg-[#141822] border border-[#2a3142] p-2.5 text-[10px] text-[#a9b3c7] space-y-1">
            <div className="flex justify-between">
              <span>Active Theme</span>
              <span className="text-white font-medium">{SLIDESHOW_THEMES[config.themeId].name}</span>
            </div>
            <div className="flex justify-between">
              <span>Slides / Duration</span>
              <span className="font-mono-tabular text-white">
                {config.slides.length} slides · {estimatedDurationSec.toFixed(1)}s
              </span>
            </div>
            <div className="flex justify-between">
              <span>Music Pacing</span>
              <span className="text-white">
                {config.musicMediaId
                  ? config.fitSlidesToMusic
                    ? 'Fit to Music'
                    : config.useBeatPacing
                    ? `Beat (${config.beatIntervalSec}s)`
                    : `${config.slideDurationSec}s/slide`
                  : 'Silent'}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-1.5">
            <button
              type="button"
              onClick={() =>
                commitSlideshow(config, 'Slideshow applied to timeline! Switch to Pro anytime for fine edits.')
              }
              className="w-full min-h-[38px] rounded-lg bg-[#273146] hover:bg-[#313e58] border border-blue-500/40 px-3 py-2 flex items-center justify-center gap-1.5 text-xs font-semibold text-white transition-colors"
            >
              <Check className="w-3.5 h-3.5 text-emerald-400" />
              <span>Apply Slideshow to Timeline</span>
            </button>
            <button
              type="button"
              onClick={() => {
                commitSlideshow(config);
                onOpenExport();
              }}
              className="w-full min-h-[40px] rounded-lg bg-blue-600 hover:bg-blue-500 px-3 py-2 flex items-center justify-center gap-1.5 text-xs font-semibold text-white shadow-sm transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Quick Export Slideshow</span>
            </button>
          </div>
        </div>
      )}

      {statusNote && (
        <div className="rounded-md bg-[#131823] border border-[#2a3347] px-2.5 py-1.5 text-[10px] text-blue-300 flex items-center gap-1.5">
          <Wand2 className="w-3 h-3 shrink-0" />
          <span>{statusNote}</span>
        </div>
      )}
    </div>
  );
};
