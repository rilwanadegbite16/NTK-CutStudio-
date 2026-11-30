/**
 * Novice-Friendly Guided Slideshow & Multi-Photo Collage Kernel.
 * Pure TypeScript — zero DOM/WebGPU/Web Audio imports so it ports 1:1 to Rust.
 *
 * Generates canonical OpenTimelineIO (OTIO) clips, Ken Burns keyframes, transitions,
 * title cards, collage blocks, and music fade-out curves while guaranteeing
 * zero data loss for any slide customized in Pro Mode (`hasProEdits === true`).
 */

import {
  AspectRatioPreset,
  MediaReference,
  OtioClip,
  OtioTransition,
  ProClipMetadata,
  defaultProMetadata,
  defaultSimpleModifiers,
} from './otioSchema';
import { rationalTime, timeRange, zeroTime } from './rationalTime';

export type SlideshowThemeId =
  | 'travel-story'
  | 'family-memories'
  | 'clean-minimal'
  | 'upbeat-social';

export type CollageLayout = 'single' | 'grid-2up' | 'grid-3up' | 'grid-4up';

export type SlideshowFramingMode = 'blur-fill' | 'smart-crop' | 'fit-bars';

export interface SlideshowSlideItem {
  id: string;
  /** Stable clip ID on V1 so Pro Mode overrides stay attached across theme/pacing updates */
  clipId: string;
  media: MediaReference;
  collageLayout: CollageLayout;
  /** Additional photos included when collageLayout !== 'single' */
  collageMedia?: MediaReference[];
  caption?: string;
  customDurationSec?: number;
}

export interface SlideshowConfig {
  enabled: boolean;
  themeId: SlideshowThemeId;
  slideDurationSec: number;
  fitSlidesToMusic: boolean;
  useBeatPacing: boolean;
  beatIntervalSec: number;
  musicMediaId: string | null;
  autoFadeOutMusic: boolean;
  aspectRatio: AspectRatioPreset;
  framingMode: SlideshowFramingMode;
  includeTitleCards: boolean;
  titleText: string;
  seed: number;
  slides: SlideshowSlideItem[];
}

export interface SlideshowClipMetadata {
  slideId: string;
  themeId: SlideshowThemeId;
  collageLayout: CollageLayout;
  collageMedia?: MediaReference[];
  framingMode: SlideshowFramingMode;
  kenBurnsPreset: string;
}

export interface SlideshowThemeDefinition {
  id: SlideshowThemeId;
  name: string;
  tagline: string;
  accentHex: string;
  defaultSlideSec: number;
  beatIntervalSec: number;
  transitionPool: OtioTransition['transition_type'][];
  transitionDurationFrames: number;
  stylePreset: string | null;
  glowOffset: number;
  titleColor: string;
  titleBg: string;
  titleFontSize: number;
  motionIntensity: number; // 0.04..0.16 zoom/pan amplitude
}

export const SLIDESHOW_THEMES: Record<SlideshowThemeId, SlideshowThemeDefinition> = {
  'travel-story': {
    id: 'travel-story',
    name: 'Travel Story',
    tagline: 'Warm film tones, sweeping Ken Burns & smooth dissolves',
    accentHex: '#f59e0b',
    defaultSlideSec: 4.0,
    beatIntervalSec: 2.0,
    transitionPool: ['SMPTE_Dissolve', 'Wipe_Left', 'SMPTE_Dissolve'],
    transitionDurationFrames: 24,
    stylePreset: 'warm-vlog',
    glowOffset: 0.12,
    titleColor: '#fffbeb',
    titleBg: 'rgba(28, 25, 23, 0.72)',
    titleFontSize: 44,
    motionIntensity: 0.1,
  },
  'family-memories': {
    id: 'family-memories',
    name: 'Family & Memories',
    tagline: 'Gentle zoom-ins, soft fades & timeless keepsake captions',
    accentHex: '#10b981',
    defaultSlideSec: 4.5,
    beatIntervalSec: 2.25,
    transitionPool: ['SMPTE_Dissolve', 'Dip_To_Black'],
    transitionDurationFrames: 30,
    stylePreset: 'cinematic',
    glowOffset: 0.18,
    titleColor: '#ffffff',
    titleBg: 'rgba(15, 23, 42, 0.72)',
    titleFontSize: 40,
    motionIntensity: 0.07,
  },
  'clean-minimal': {
    id: 'clean-minimal',
    name: 'Clean Minimal',
    tagline: 'Crisp natural color, subtle drift & gallery framing',
    accentHex: '#60a5fa',
    defaultSlideSec: 3.5,
    beatIntervalSec: 1.75,
    transitionPool: ['SMPTE_Dissolve'],
    transitionDurationFrames: 16,
    stylePreset: null,
    glowOffset: 0.0,
    titleColor: '#f8fafc',
    titleBg: 'rgba(15, 17, 23, 0.65)',
    titleFontSize: 38,
    motionIntensity: 0.05,
  },
  'upbeat-social': {
    id: 'upbeat-social',
    name: 'Upbeat Social',
    tagline: 'Punchy vivid look, lively cuts & beat-synced energy',
    accentHex: '#ec4899',
    defaultSlideSec: 2.5,
    beatIntervalSec: 1.25,
    transitionPool: ['Wipe_Left', 'SMPTE_Dissolve', 'Dip_To_Black'],
    transitionDurationFrames: 14,
    stylePreset: 'vivid',
    glowOffset: 0.08,
    titleColor: '#ffffff',
    titleBg: 'rgba(17, 24, 39, 0.82)',
    titleFontSize: 46,
    motionIntensity: 0.14,
  },
};

export function createDefaultSlideshowConfig(
  mediaBin: MediaReference[],
  aspectRatio: AspectRatioPreset = '16:9'
): SlideshowConfig {
  const visuals = mediaBin
    .filter((m) => m.media_kind === 'video' || m.media_kind === 'image')
    .slice(0, 4);
  const firstMusic = mediaBin.find((m) => m.media_kind === 'audio') || null;

  const slides: SlideshowSlideItem[] = visuals.map((m, idx) => ({
    id: `slide-${idx + 1}`,
    clipId: `slide-clip-${idx + 1}`,
    media: m,
    collageLayout: 'single',
    caption: idx === 0 ? 'My Story Begins' : undefined,
  }));

  return {
    enabled: false,
    themeId: 'travel-story',
    slideDurationSec: 4.0,
    fitSlidesToMusic: false,
    useBeatPacing: false,
    beatIntervalSec: 2.0,
    musicMediaId: firstMusic?.id || null,
    autoFadeOutMusic: true,
    aspectRatio,
    framingMode: 'blur-fill',
    includeTitleCards: true,
    titleText: 'Coastal Memories',
    seed: 1,
    slides,
  };
}

/** Deterministic pseudo-random integer in [0..max-1] for reproducible "Surprise Me" re-rolls. */
export function seededIndex(seed: number, step: number, max: number): number {
  if (max <= 1) return 0;
  let x = (Math.imul(seed + 1, 2654435761) ^ Math.imul(step + 17, 1597334677)) >>> 0;
  x = ((x >>> 16) ^ x) >>> 0;
  return x % max;
}

/**
 * Exact integer frame pacing for slideshow slides.
 * Supports:
 * - "Fit Slides to Music": distributes total music frames cleanly across all slides with zero drift
 * - Beat-interval pacing: snaps each slide duration to integer multiples of beatIntervalSec
 * - Manual slide duration slider: converts seconds -> exact integer frames
 */
export function computeSlideDurationsFrames(
  slides: SlideshowSlideItem[],
  config: SlideshowConfig,
  musicDurationFrames: number | null,
  fps: number
): number[] {
  const count = slides.length;
  if (count === 0) return [];
  const minFrames = Math.max(15, Math.round(fps * 0.75));

  if (config.fitSlidesToMusic && musicDurationFrames && musicDurationFrames > 0) {
    const targetTotal = Math.max(minFrames * count, Math.round(musicDurationFrames));
    const base = Math.floor(targetTotal / count);
    let remainder = targetTotal - base * count;
    return slides.map(() => {
      const extra = remainder > 0 ? 1 : 0;
      if (remainder > 0) remainder -= 1;
      return Math.max(minFrames, base + extra);
    });
  }

  return slides.map((slide) => {
    const rawSec = slide.customDurationSec ?? config.slideDurationSec;
    if (config.useBeatPacing && config.beatIntervalSec > 0) {
      const beats = Math.max(1, Math.round(rawSec / config.beatIntervalSec));
      const snappedSec = beats * config.beatIntervalSec;
      return Math.max(minFrames, Math.round(snappedSec * fps));
    }
    return Math.max(minFrames, Math.round(rawSec * fps));
  });
}

export type KenBurnsPattern =
  | 'zoom-in-center'
  | 'zoom-out-center'
  | 'pan-left-zoom'
  | 'pan-right-zoom'
  | 'pan-up-gentle';

const KEN_BURNS_PATTERNS: KenBurnsPattern[] = [
  'zoom-in-center',
  'pan-right-zoom',
  'zoom-out-center',
  'pan-left-zoom',
  'pan-up-gentle',
];

/**
 * Generate smooth Ken Burns keyframes (scaleX, scaleY, positionX, positionY)
 * for a slide clip using exact integer RationalTime frames.
 */
export function buildKenBurnsKeyframes(
  pattern: KenBurnsPattern,
  intensity: number,
  durationFrames: number,
  fps: number,
  slideId: string
): ProClipMetadata['keyframes'] {
  const amp = Math.max(0.03, Math.min(0.2, intensity));
  const endFrame = Math.max(1, durationFrames);

  let startScale = 1.0;
  let endScale = 1.0 + amp;
  let startX = 0;
  let endX = 0;
  let startY = 0;
  let endY = 0;

  switch (pattern) {
    case 'zoom-in-center':
      startScale = 1.0;
      endScale = 1.0 + amp;
      break;
    case 'zoom-out-center':
      startScale = 1.0 + amp;
      endScale = 1.0;
      break;
    case 'pan-left-zoom':
      startScale = 1.06;
      endScale = 1.06 + amp * 0.6;
      startX = amp * 0.45;
      endX = -amp * 0.45;
      break;
    case 'pan-right-zoom':
      startScale = 1.06;
      endScale = 1.06 + amp * 0.6;
      startX = -amp * 0.45;
      endX = amp * 0.45;
      break;
    case 'pan-up-gentle':
      startScale = 1.05;
      endScale = 1.05 + amp * 0.5;
      startY = amp * 0.35;
      endY = -amp * 0.35;
      break;
  }

  return {
    scaleX: [
      { id: `${slideId}-sx-0`, time: rationalTime(0, fps), value: Number(startScale.toFixed(3)), easing: 'ease-in-out' },
      { id: `${slideId}-sx-1`, time: rationalTime(endFrame, fps), value: Number(endScale.toFixed(3)), easing: 'ease-in-out' },
    ],
    scaleY: [
      { id: `${slideId}-sy-0`, time: rationalTime(0, fps), value: Number(startScale.toFixed(3)), easing: 'ease-in-out' },
      { id: `${slideId}-sy-1`, time: rationalTime(endFrame, fps), value: Number(endScale.toFixed(3)), easing: 'ease-in-out' },
    ],
    positionX: [
      { id: `${slideId}-px-0`, time: rationalTime(0, fps), value: Number(startX.toFixed(3)), easing: 'ease-in-out' },
      { id: `${slideId}-px-1`, time: rationalTime(endFrame, fps), value: Number(endX.toFixed(3)), easing: 'ease-in-out' },
    ],
    positionY: [
      { id: `${slideId}-py-0`, time: rationalTime(0, fps), value: Number(startY.toFixed(3)), easing: 'ease-in-out' },
      { id: `${slideId}-py-1`, time: rationalTime(endFrame, fps), value: Number(endY.toFixed(3)), easing: 'ease-in-out' },
    ],
  };
}

/**
 * Build a canonical OTIO `Clip.2` for a slideshow slide.
 * ZERO DATA LOSS GUARANTEE:
 * If `existingClip` already has `hasProEdits === true` and `forceResetToTheme` is false,
 * all Pro transforms, color grades, audio EQ/compressor, effects, and custom keyframes
 * are preserved intact!
 */
export function buildSlideshowClipForSlide(
  slide: SlideshowSlideItem,
  index: number,
  durationFrames: number,
  config: SlideshowConfig,
  fps: number,
  existingClip?: OtioClip | null,
  forceResetToTheme = false
): OtioClip {
  const theme = SLIDESHOW_THEMES[config.themeId] || SLIDESHOW_THEMES['travel-story'];
  const pattern = KEN_BURNS_PATTERNS[seededIndex(config.seed, index, KEN_BURNS_PATTERNS.length)];
  const safeDur = Math.max(15, Math.round(durationFrames));

  const slideMeta: SlideshowClipMetadata = {
    slideId: slide.id,
    themeId: config.themeId,
    collageLayout: slide.collageLayout,
    ...(slide.collageMedia && slide.collageMedia.length > 0 ? { collageMedia: slide.collageMedia } : {}),
    framingMode: config.framingMode,
    kenBurnsPreset: pattern,
  };

  // Preserve manual Pro customizations unless user explicitly clicked "Reset Slide to Theme"
  if (existingClip && existingClip.metadata['cutcraft.pro'].hasProEdits && !forceResetToTheme) {
    const cloned: OtioClip = JSON.parse(JSON.stringify(existingClip));
    cloned.source_range = timeRange(
      cloned.source_range.start_time,
      rationalTime(safeDur, fps)
    );
    cloned.metadata['ntkcutstudio.slideshow'] = slideMeta;
    cloned.metadata['ntkcutstudio.pro'] = cloned.metadata['cutcraft.pro'];
    cloned.metadata['ntkcutstudio.simple'] = cloned.metadata['cutcraft.simple'];
    return cloned;
  }

  // Ensure available_range covers slide duration for still images / short assets
  const mediaRef: MediaReference = {
    ...slide.media,
    available_range:
      slide.media.available_range.duration.value < safeDur
        ? timeRange(zeroTime(fps), rationalTime(Math.max(safeDur, fps * 10), fps))
        : slide.media.available_range,
  };

  const keyframes =
    slide.collageLayout === 'single'
      ? buildKenBurnsKeyframes(pattern, theme.motionIntensity, safeDur, fps, slide.id)
      : {};

  const proMeta = defaultProMetadata({
    hasProEdits: false,
    keyframes,
  });

  const simpleMeta = defaultSimpleModifiers({
    stylePreset: theme.stylePreset,
    glowOffset: theme.glowOffset,
  });

  const clipName =
    slide.collageLayout !== 'single'
      ? `Collage (${slide.collageLayout.replace('grid-', '').toUpperCase()}) — ${slide.media.name}`
      : slide.media.name;

  return {
    OTIO_SCHEMA: 'Clip.2',
    id: slide.clipId,
    name: clipName,
    media_reference: mediaRef,
    source_range: timeRange(zeroTime(fps), rationalTime(safeDur, fps)),
    effects: [],
    markers: [],
    enabled: true,
    metadata: {
      'cutcraft.pro': proMeta,
      'cutcraft.simple': simpleMeta,
      'cutcraft.sync': { role: 'primary' },
      'cutcraft.colorTag': slide.collageLayout !== 'single' ? 'purple' : 'emerald',
      'ntkcutstudio.pro': proMeta,
      'ntkcutstudio.simple': simpleMeta,
      'ntkcutstudio.slideshow': slideMeta,
    },
  };
}

/** Pick a deterministic theme transition for the boundary after slide `index`. */
export function buildSlideshowTransition(
  index: number,
  config: SlideshowConfig,
  fps: number,
  slideDurationFrames: number
): OtioTransition {
  const theme = SLIDESHOW_THEMES[config.themeId] || SLIDESHOW_THEMES['travel-story'];
  const trType =
    theme.transitionPool[seededIndex(config.seed + 31, index, theme.transitionPool.length)];
  const maxDur = Math.max(8, Math.floor(slideDurationFrames / 3));
  const dur = Math.min(theme.transitionDurationFrames, maxDur);
  const half = Math.max(4, Math.floor(dur / 2));

  return {
    OTIO_SCHEMA: 'Transition.1',
    id: `slide-tr-${index + 1}`,
    name: trType.replace(/_/g, ' '),
    transition_type: trType,
    in_offset: rationalTime(half, fps),
    out_offset: rationalTime(dur - half, fps),
    metadata: {
      'ntkcutstudio.slideshow': { themeId: config.themeId, seed: config.seed },
    },
  };
}
