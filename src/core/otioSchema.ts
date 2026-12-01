/**
 * OpenTimelineIO-compatible canonical non-destructive JSON tree.
 * Single source of truth shared between Simple Mode, Pro Mode, Mobile PWA,
 * and portable 1:1 to Rust (`native-antigravity/crates/nle-core/src/otio_model.rs`).
 */

import {
  RationalTime,
  TimeRange,
  addTime,
  rationalTime,
  timeRange,
  zeroTime,
} from './rationalTime';
import {
  EvaluatedPresetStackOutput,
  PresetDefinition,
  PresetStackItem,
  RichTransitionType,
  ShortcutProfileId,
  evaluatePresetStack,
} from './presetRegistry';
import type { SpeedRampConfig } from './speedRamp';
import type { WatermarkRemovalRegion } from './watermarkRemoval';

export type TrackKind = 'Video' | 'Audio';
export type AspectRatioPreset = '16:9' | '9:16' | '1:1';
export type SafeZonePreset = 'none' | '9:16' | '4:5' | '1:1' | '16:9';
export type PreviewResolution = '1/4' | '1/2' | 'Full';
export type EasingMode = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'bezier';

export interface Keyframe {
  id: string;
  /** Time offset in frames relative to clip start */
  time: RationalTime;
  value: number;
  easing: EasingMode;
  /** Cubic bezier control points [x1, y1, x2, y2] in [0..1] when easing === 'bezier' */
  handles?: [number, number, number, number];
}

export interface ClipTransform {
  positionX: number; // normalized offset -1..1 (0 = center)
  positionY: number; // normalized offset -1..1 (0 = center)
  scaleX: number; // 1.0 = 100%
  scaleY: number; // 1.0 = 100%
  rotation: number; // degrees
  anchorX: number; // 0..1 (0.5 center)
  anchorY: number; // 0..1 (0.5 center)
  opacity: number; // 0..1
}

export interface ClipColorGrade {
  exposure: number; // -2..2
  contrast: number; // 0..2 (1 neutral)
  saturation: number; // 0..2 (1 neutral)
  temperature: number; // -1..1
  tint: number; // -1..1
  glow: number; // 0..1
  aiAutoEnhance: boolean;
  /** 3-way Lift RGB offset [-0.5..0.5], neutral [0,0,0] */
  lift?: [number, number, number];
  /** 3-way Gamma RGB power [0.3..2.5], neutral [1,1,1] */
  gamma?: [number, number, number];
  /** 3-way Gain RGB multiplier [0.2..2.5], neutral [1,1,1] */
  gain?: [number, number, number];
}

export interface ClipMaskSettings {
  enabled: boolean;
  shape: 'circle' | 'rectangle' | 'linear';
  centerX: number; // 0..1
  centerY: number; // 0..1
  width: number; // 0.05..1
  height: number; // 0.05..1
  rotationDeg: number; // -180..180
  feather: number; // 0..1
  invert: boolean;
}

export interface ClipAudioSettings {
  volume: number; // 0..2 (1 = 0dB, 0.85 = 85%)
  pan: number; // -1..1
  highPassHz: number;
  noiseReduction: number; // 0..1
  eqLowDb: number; // -12..+12 dB (120 Hz lowshelf)
  eqMidDb: number; // -12..+12 dB (1 kHz peaking)
  eqHighDb: number; // -12..+12 dB (8 kHz highshelf)
  compressorThresholdDb: number; // -48..0 dB
  compressorRatio: number; // 1..12 (:1)
  autoDuck: boolean;
  routingBus: string; // e.g., 'Main Out', 'Dialogue', 'SFX'
}

export interface TextOverlayStyle {
  text: string;
  fontSize: number;
  color: string;
  backgroundColor: string;
  positionY: number; // 0..1 vertical placement
  fontWeight: number;
}

/**
 * Canonical Pro-Mode clip settings.
 * Never wiped by Simple Mode macro sliders.
 */
export interface ProClipMetadata {
  hasProEdits: boolean;
  transform: ClipTransform;
  color: ClipColorGrade;
  audio: ClipAudioSettings;
  speed: number; // 0.25..4
  speedRamp?: SpeedRampConfig;
  mask?: ClipMaskSettings;
  watermarkRemovals?: WatermarkRemovalRegion[];
  keyframes: Record<string, Keyframe[]>; // property name e.g. 'opacity', 'scaleX', 'positionX', 'volume'
  textOverlay?: TextOverlayStyle;
}

/**
 * Non-destructive Simple-Mode modifier layer (relative offsets & presets).
 * Merged additively/multiplicatively on top of ProClipMetadata at render time
 * so toggling Simple <-> Pro causes ZERO data loss.
 */
export interface SimpleClipModifiers {
  volumeOffset: number; // additive offset (-1..1), 0 = neutral
  glowOffset: number; // additive offset (-1..1), 0 = neutral
  speedMultiplier: number; // multiplicative (0.25..4), 1 = neutral
  autoDuckOverride: boolean | null;
  stylePreset: string | null; // e.g. 'cinematic', 'warm-vlog', 'noir', 'vivid'
}

export interface SyncLinkMetadata {
  /** Primary clip ID this overlay/audio clip is magnetically synced to */
  linkedClipId?: string;
  /** Offset in timeline frames from linked clip start when sync-locked */
  linkOffsetFrames?: number;
  role?: 'primary' | 'overlay' | 'caption' | 'linked-audio' | 'music' | 'sfx';
}

export interface OtioMarker {
  OTIO_SCHEMA: 'Marker.2';
  id: string;
  name: string;
  color: 'RED' | 'GREEN' | 'BLUE' | 'YELLOW' | 'ORANGE' | 'PURPLE' | 'CYAN';
  marked_range: TimeRange;
  metadata: Record<string, unknown>;
}

export interface OtioEffect {
  OTIO_SCHEMA: 'Effect.1';
  id: string;
  name: string;
  effect_name: string;
  enabled: boolean;
  sourceMode: 'pro' | 'simple' | 'ai';
  metadata: Record<string, unknown>;
}

export interface MediaReference {
  OTIO_SCHEMA: 'ExternalReference.1' | 'MissingReference.1' | 'GeneratorReference.1';
  id: string;
  name: string;
  target_url: string;
  proxy_url?: string;
  available_range: TimeRange;
  media_kind: 'video' | 'audio' | 'image' | 'text' | 'generator';
  /** Visual synthesis descriptor for built-in deterministic studio footage when offline */
  syntheticScene?: 'beach-guitar' | 'bridge-interview' | 'broll-city' | 'sunset-drone' | 'studio-mic' | 'ocean-walk' | 'acoustic-closeup' | 'cafe-reel';
  width: number;
  height: number;
  fps: number;
  sampleRate?: number;
  channels?: number;
  /** Precomputed normalized RMS waveform peaks [0..1] for instant UI & silence detection */
  waveformPeaks?: number[];
  /** Folder path in Pro Media Bin */
  binFolder: string;
  /** File size in bytes if imported */
  fileSizeBytes?: number;
  /** OPFS cache key if persisted locally */
  opfsKey?: string;
  metadata: Record<string, unknown>;
}

export interface OtioClip {
  OTIO_SCHEMA: 'Clip.2';
  id: string;
  name: string;
  media_reference: MediaReference;
  source_range: TimeRange;
  effects: OtioEffect[];
  markers: OtioMarker[];
  enabled: boolean;
  metadata: {
    'cutcraft.pro': ProClipMetadata;
    'cutcraft.simple': SimpleClipModifiers;
    'cutcraft.sync'?: SyncLinkMetadata;
    'cutcraft.colorTag'?: string;
    'ntkcutstudio.pro'?: ProClipMetadata;
    'ntkcutstudio.simple'?: SimpleClipModifiers;
    /** Composable ordered multi-preset stack (LUT + grain + motion + audio + vignette, etc.) */
    'ntkcutstudio.presetStack'?: PresetStackItem[];
    /** True when this clip acts as a timeline Adjustment Layer applying its presetStack to tracks beneath */
    'ntkcutstudio.isAdjustmentLayer'?: boolean;
    'ntkcutstudio.slideshow'?: {
      slideId: string;
      themeId: string;
      collageLayout: 'single' | 'grid-2up' | 'grid-3up' | 'grid-4up';
      collageMedia?: MediaReference[];
      framingMode: 'blur-fill' | 'smart-crop' | 'fit-bars';
      kenBurnsPreset?: string;
    };
    [key: string]: unknown;
  };
}

export interface OtioGap {
  OTIO_SCHEMA: 'Gap.1';
  id: string;
  name: string;
  source_range: TimeRange;
  effects: OtioEffect[];
  markers: OtioMarker[];
  metadata: Record<string, unknown>;
}

export interface OtioTransition {
  OTIO_SCHEMA: 'Transition.1';
  id: string;
  name: string;
  transition_type: RichTransitionType;
  in_offset: RationalTime;
  out_offset: RationalTime;
  metadata: Record<string, unknown>;
}

export type TrackChild = OtioClip | OtioGap | OtioTransition | OtioStack;

export interface TrackHeaderState {
  code: string; // e.g., 'V1', 'V2', 'A1', 'A2'
  locked: boolean;
  muted: boolean;
  solo: boolean;
  syncLocked: boolean;
  targetPatched: boolean;
  volume: number; // 0..2 (1 = 0dB)
  pan: number; // -1..1
  noiseReduction?: boolean;
}

export interface OtioTrack {
  OTIO_SCHEMA: 'Track.1';
  id: string;
  name: string;
  kind: TrackKind;
  children: TrackChild[];
  effects: OtioEffect[];
  markers: OtioMarker[];
  enabled: boolean;
  metadata: {
    'cutcraft.track': TrackHeaderState;
    [key: string]: unknown;
  };
}

/** Nested Stack supports both root Timeline tracks and compound/nested clips. */
export interface OtioStack {
  OTIO_SCHEMA: 'Stack.1';
  id: string;
  name: string;
  source_range?: TimeRange;
  children: (OtioTrack | TrackChild)[];
  effects: OtioEffect[];
  markers: OtioMarker[];
  metadata: Record<string, unknown>;
}

export interface TranscriptSegment {
  id: string;
  start: RationalTime;
  end: RationalTime;
  text: string;
  speaker?: string;
  confidence: number;
}

export interface ProjectSettings {
  fps: number;
  width: number;
  height: number;
  aspectRatio: AspectRatioPreset;
  previewResolution: PreviewResolution;
  useProxies: boolean;
  snapEnabled: boolean;
  linkSelection: boolean;
  masterVolume: number;
  masterMuted: boolean;
  safeZoneOverlay?: SafeZonePreset;
}

export interface OtioTimeline {
  OTIO_SCHEMA: 'Timeline.1';
  id: string;
  name: string;
  global_start_time: RationalTime;
  tracks: OtioStack;
  metadata: {
    'cutcraft.settings': ProjectSettings;
    'cutcraft.mediaBin': MediaReference[];
    'cutcraft.transcript': TranscriptSegment[];
    'cutcraft.markers': OtioMarker[];
    'cutcraft.version': string;
    'ntkcutstudio.customPresets'?: PresetDefinition[];
    'ntkcutstudio.shortcutProfile'?: ShortcutProfileId;
    [key: string]: unknown;
  };
}

// ============================================================================
// Default Factories & Effective Parameter Evaluation
// ============================================================================

export function defaultProMetadata(overrides?: Partial<ProClipMetadata>): ProClipMetadata {
  return {
    hasProEdits: overrides?.hasProEdits ?? false,
    transform: {
      positionX: 0,
      positionY: 0,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      anchorX: 0.5,
      anchorY: 0.5,
      opacity: 1,
      ...(overrides?.transform || {}),
    },
    color: {
      exposure: 0,
      contrast: 1,
      saturation: 1,
      temperature: 0,
      tint: 0,
      glow: 0,
      aiAutoEnhance: false,
      lift: [0, 0, 0],
      gamma: [1, 1, 1],
      gain: [1, 1, 1],
      ...(overrides?.color || {}),
    },
    audio: {
      volume: 1,
      pan: 0,
      highPassHz: 0,
      noiseReduction: 0,
      eqLowDb: 0,
      eqMidDb: 0,
      eqHighDb: 0,
      compressorThresholdDb: -18,
      compressorRatio: 2.5,
      autoDuck: false,
      routingBus: 'Main Out',
      ...(overrides?.audio || {}),
    },
    speed: overrides?.speed ?? 1,
    ...(overrides?.speedRamp ? { speedRamp: overrides.speedRamp } : {}),
    ...(overrides?.mask ? { mask: overrides.mask } : {}),
    ...(overrides?.watermarkRemovals ? { watermarkRemovals: overrides.watermarkRemovals } : {}),
    keyframes: overrides?.keyframes || {},
    ...(overrides?.textOverlay ? { textOverlay: overrides.textOverlay } : {}),
  };
}

export function defaultSimpleModifiers(
  overrides?: Partial<SimpleClipModifiers>
): SimpleClipModifiers {
  return {
    volumeOffset: 0,
    glowOffset: 0,
    speedMultiplier: 1,
    autoDuckOverride: null,
    stylePreset: null,
    ...overrides,
  };
}

/**
 * Evaluate cubic bezier or named easing curve at normalized t in [0..1].
 */
export function evaluateEasing(
  t: number,
  easing: EasingMode,
  handles: [number, number, number, number] = [0.25, 0.1, 0.25, 1]
): number {
  const clamped = Math.max(0, Math.min(1, t));
  switch (easing) {
    case 'linear':
      return clamped;
    case 'ease-in':
      return clamped * clamped * clamped;
    case 'ease-out':
      return 1 - Math.pow(1 - clamped, 3);
    case 'ease-in-out':
      return clamped < 0.5
        ? 4 * clamped * clamped * clamped
        : 1 - Math.pow(-2 * clamped + 2, 3) / 2;
    case 'bezier': {
      const [, y1, , y2] = handles;
      const u = 1 - clamped;
      return 3 * u * u * clamped * y1 + 3 * u * clamped * clamped * y2 + clamped * clamped * clamped;
    }
  }
}

/**
 * Evaluate a keyframed property at local clip frame `localFrame`.
 */
export function evaluateKeyframedValue(
  baseValue: number,
  keyframes: Keyframe[] | undefined,
  localFrame: number
): number {
  if (!keyframes || keyframes.length === 0) return baseValue;
  const sorted = [...keyframes].sort((a, b) => a.time.value - b.time.value);
  if (localFrame <= sorted[0].time.value) return sorted[0].value;
  if (localFrame >= sorted[sorted.length - 1].time.value) {
    return sorted[sorted.length - 1].value;
  }
  for (let i = 0; i < sorted.length - 1; i++) {
    const k0 = sorted[i];
    const k1 = sorted[i + 1];
    if (localFrame >= k0.time.value && localFrame <= k1.time.value) {
      const span = Math.max(1, k1.time.value - k0.time.value);
      const t = (localFrame - k0.time.value) / span;
      const eased = evaluateEasing(t, k0.easing, k0.handles);
      return k0.value + (k1.value - k0.value) * eased;
    }
  }
  return baseValue;
}

export interface EffectiveClipParams {
  transform: ClipTransform;
  color: ClipColorGrade;
  audio: ClipAudioSettings;
  volume: number;
  pan: number;
  speed: number;
  speedRamp?: SpeedRampConfig;
  mask?: ClipMaskSettings;
  watermarkRemovals: WatermarkRemovalRegion[];
  autoDuck: boolean;
  stylePreset: string | null;
  presetFx: EvaluatedPresetStackOutput;
}

/**
 * Merge canonical Pro parameters + keyframe curves + non-destructive Simple modifiers
 * + ordered Clip Preset Stack + any active Adjustment Layer Preset Stack above it.
 * Guarantees Simple Mode edits never destroy Pro keyframes or settings.
 */
export function computeEffectiveClipParams(
  clip: OtioClip,
  localFrame = 0,
  adjustmentStack: PresetStackItem[] = []
): EffectiveClipParams {
  const pro = clip.metadata['cutcraft.pro'];
  const simple = clip.metadata['cutcraft.simple'];
  const kf = pro.keyframes || {};

  const clipStack = clip.metadata['ntkcutstudio.presetStack'] || [];
  const combinedStack =
    adjustmentStack.length > 0 ? [...clipStack, ...adjustmentStack] : clipStack;
  const presetFx = evaluatePresetStack(
    combinedStack,
    localFrame,
    Math.max(1, clip.source_range.duration.value)
  );

  const transform: ClipTransform = {
    positionX:
      evaluateKeyframedValue(pro.transform.positionX, kf.positionX, localFrame) +
      presetFx.motionPosXDelta,
    positionY:
      evaluateKeyframedValue(pro.transform.positionY, kf.positionY, localFrame) +
      presetFx.motionPosYDelta,
    scaleX:
      evaluateKeyframedValue(pro.transform.scaleX, kf.scaleX, localFrame) *
      presetFx.motionScaleMult,
    scaleY:
      evaluateKeyframedValue(pro.transform.scaleY, kf.scaleY, localFrame) *
      presetFx.motionScaleMult,
    rotation:
      evaluateKeyframedValue(pro.transform.rotation, kf.rotation, localFrame) +
      presetFx.motionRotDelta,
    anchorX: pro.transform.anchorX,
    anchorY: pro.transform.anchorY,
    opacity: Math.max(
      0,
      Math.min(1, evaluateKeyframedValue(pro.transform.opacity, kf.opacity, localFrame))
    ),
  };

  let exposure = pro.color.exposure;
  let contrast = pro.color.contrast;
  let saturation = pro.color.saturation;
  let temperature = pro.color.temperature;
  if (pro.color.aiAutoEnhance) {
    contrast *= 1.12;
    saturation *= 1.14;
    exposure += 0.08;
  }
  if (simple.stylePreset === 'cinematic') {
    contrast *= 1.18;
    saturation *= 0.92;
    temperature += 0.12;
  } else if (simple.stylePreset === 'warm-vlog') {
    temperature += 0.25;
    saturation *= 1.15;
  } else if (simple.stylePreset === 'noir') {
    saturation = 0;
    contrast *= 1.35;
  } else if (simple.stylePreset === 'vivid') {
    saturation *= 1.38;
    contrast *= 1.1;
  }

  // Layer composable preset stack color deltas cleanly on top
  exposure = Math.max(-2, Math.min(2, exposure + presetFx.exposureDelta));
  contrast = Math.max(0.2, Math.min(2.5, contrast * presetFx.contrastMult));
  saturation = Math.max(0, Math.min(2.5, saturation * presetFx.saturationMult));
  temperature = Math.max(-1, Math.min(1, temperature + presetFx.temperatureDelta));

  const color: ClipColorGrade = {
    ...pro.color,
    exposure,
    contrast,
    saturation,
    temperature,
    glow: Math.max(0, Math.min(1, pro.color.glow + simple.glowOffset + presetFx.glowDelta)),
    lift: pro.color.lift ?? [0, 0, 0],
    gamma: pro.color.gamma ?? [1, 1, 1],
    gain: pro.color.gain ?? [1, 1, 1],
  };

  const baseVol = evaluateKeyframedValue(pro.audio.volume, kf.volume, localFrame);
  const volume = Math.max(0, Math.min(2, baseVol + simple.volumeOffset));
  const speed = Math.max(0.25, Math.min(4, pro.speed * simple.speedMultiplier));
  const autoDuck =
    simple.autoDuckOverride !== null
      ? simple.autoDuckOverride
      : presetFx.audioAutoDuckOverride !== null
      ? presetFx.audioAutoDuckOverride
      : pro.audio.autoDuck;

  const audio: ClipAudioSettings = {
    ...pro.audio,
    volume,
    autoDuck,
    eqLowDb: Math.max(-12, Math.min(12, pro.audio.eqLowDb + presetFx.audioEqLowDelta)),
    eqMidDb: Math.max(-12, Math.min(12, pro.audio.eqMidDb + presetFx.audioEqMidDelta)),
    eqHighDb: Math.max(-12, Math.min(12, pro.audio.eqHighDb + presetFx.audioEqHighDelta)),
    highPassHz:
      presetFx.audioHighPassHz !== null
        ? Math.max(pro.audio.highPassHz, presetFx.audioHighPassHz)
        : pro.audio.highPassHz,
    compressorThresholdDb:
      presetFx.audioCompressorThresholdDb !== null
        ? presetFx.audioCompressorThresholdDb
        : pro.audio.compressorThresholdDb,
    compressorRatio:
      presetFx.audioCompressorRatio !== null
        ? presetFx.audioCompressorRatio
        : pro.audio.compressorRatio,
    noiseReduction: Math.max(
      0,
      Math.min(1, pro.audio.noiseReduction + presetFx.audioNoiseReductionDelta)
    ),
  };

  return {
    transform,
    color,
    audio,
    volume,
    pan: pro.audio.pan,
    speed,
    speedRamp: pro.speedRamp,
    mask: pro.mask,
    watermarkRemovals: (pro.watermarkRemovals || []).filter((r) => r.enabled),
    autoDuck,
    stylePreset: simple.stylePreset,
    presetFx,
  };
}

// ============================================================================
// Timeline Range Helpers
// ============================================================================

export function getChildDuration(child: TrackChild, fps: number): RationalTime {
  if (child.OTIO_SCHEMA === 'Transition.1') {
    // OTIO Transitions overlap adjacent items and contribute 0 net duration to track length
    return zeroTime(fps);
  }
  if (child.OTIO_SCHEMA === 'Stack.1') {
    if (child.source_range) return child.source_range.duration;
    return zeroTime(fps);
  }
  return child.source_range.duration;
}

export interface PositionedTrackItem {
  item: TrackChild;
  index: number;
  start: RationalTime;
  duration: RationalTime;
  end: RationalTime;
}

/** Compute exact non-overlapping timeline ranges for every child in a track. */
export function getTrackLayout(track: OtioTrack, fps: number): PositionedTrackItem[] {
  const result: PositionedTrackItem[] = [];
  let cursor = zeroTime(fps);
  for (let i = 0; i < track.children.length; i++) {
    const item = track.children[i];
    if (item.OTIO_SCHEMA === 'Transition.1') {
      const start = rationalTime(Math.max(0, cursor.value - item.in_offset.value), fps);
      const dur = addTime(item.in_offset, item.out_offset);
      result.push({
        item,
        index: i,
        start,
        duration: dur,
        end: addTime(start, dur),
      });
      continue;
    }
    const dur = getChildDuration(item, fps);
    const end = addTime(cursor, dur);
    result.push({ item, index: i, start: cursor, duration: dur, end });
    cursor = end;
  }
  return result;
}

export function getTrackDuration(track: OtioTrack, fps: number): RationalTime {
  let cursor = zeroTime(fps);
  for (const child of track.children) {
    if (child.OTIO_SCHEMA === 'Transition.1') continue;
    cursor = addTime(cursor, getChildDuration(child, fps));
  }
  return cursor;
}

export function getTimelineTracks(timeline: OtioTimeline): OtioTrack[] {
  return timeline.tracks.children.filter(
    (c): c is OtioTrack => c.OTIO_SCHEMA === 'Track.1'
  );
}

export function getTimelineDuration(timeline: OtioTimeline): RationalTime {
  const fps = timeline.metadata['cutcraft.settings'].fps;
  let maxFrames = 0;
  for (const track of getTimelineTracks(timeline)) {
    const d = getTrackDuration(track, fps);
    if (d.value > maxFrames) maxFrames = d.value;
  }
  return rationalTime(maxFrames, fps);
}

export function findClipById(
  timeline: OtioTimeline,
  clipId: string
): { track: OtioTrack; clip: OtioClip; index: number; startFrame: number } | null {
  const fps = timeline.metadata['cutcraft.settings'].fps;
  for (const track of getTimelineTracks(timeline)) {
    const layout = getTrackLayout(track, fps);
    for (const entry of layout) {
      if (entry.item.OTIO_SCHEMA === 'Clip.2' && entry.item.id === clipId) {
        return {
          track,
          clip: entry.item,
          index: entry.index,
          startFrame: entry.start.value,
        };
      }
    }
  }
  return null;
}

/** Deep clone helper keeping canonical state immutable across commands. */
export function cloneTimeline(timeline: OtioTimeline): OtioTimeline {
  return JSON.parse(JSON.stringify(timeline)) as OtioTimeline;
}

/** Serialize timeline to standard OpenTimelineIO `.otio` JSON string. */
export function serializeOTIO(timeline: OtioTimeline): string {
  return JSON.stringify(timeline, null, 2);
}

/** Parse and validate an `.otio` JSON file back into a canonical OtioTimeline. */
export function deserializeOTIO(jsonText: string): OtioTimeline {
  const parsed = JSON.parse(jsonText) as Partial<OtioTimeline>;
  if (!parsed || parsed.OTIO_SCHEMA !== 'Timeline.1' || !parsed.tracks) {
    throw new Error('Invalid OTIO JSON: root must have OTIO_SCHEMA "Timeline.1" and a tracks Stack.');
  }
  const fps = parsed.global_start_time?.rate || parsed.metadata?.['cutcraft.settings']?.fps || 30;
  const settings: ProjectSettings = {
    fps,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    previewResolution: '1/2',
    useProxies: false,
    snapEnabled: true,
    linkSelection: true,
    masterVolume: 1,
    masterMuted: false,
    ...(parsed.metadata?.['cutcraft.settings'] || {}),
  };

  // Ensure every clip has valid cutcraft.pro and cutcraft.simple namespaces
  const tracks = (parsed.tracks.children || []).map((child, idx) => {
    if ((child as OtioTrack).OTIO_SCHEMA !== 'Track.1') return child;
    const t = child as OtioTrack;
    const kind: TrackKind = t.kind === 'Audio' ? 'Audio' : 'Video';
    const children = (t.children || []).map((c, cIdx) => {
      if (c.OTIO_SCHEMA === 'Clip.2') {
        const proMeta = defaultProMetadata(
          c.metadata?.['ntkcutstudio.pro'] || c.metadata?.['cutcraft.pro']
        );
        const simpleMeta = defaultSimpleModifiers(
          c.metadata?.['ntkcutstudio.simple'] || c.metadata?.['cutcraft.simple']
        );
        return {
          ...c,
          id: c.id || `clip-${idx}-${cIdx}`,
          enabled: c.enabled ?? true,
          effects: c.effects || [],
          markers: c.markers || [],
          metadata: {
            ...c.metadata,
            'cutcraft.pro': proMeta,
            'cutcraft.simple': simpleMeta,
            'ntkcutstudio.pro': proMeta,
            'ntkcutstudio.simple': simpleMeta,
          },
        } as OtioClip;
      }
      return c;
    });
    return {
      ...t,
      id: t.id || `track-${idx}`,
      enabled: t.enabled ?? true,
      effects: t.effects || [],
      markers: t.markers || [],
      children,
      metadata: {
        ...t.metadata,
        'cutcraft.track': {
          code: kind === 'Video' ? `V${idx + 1}` : `A${idx + 1}`,
          locked: false,
          muted: false,
          solo: false,
          syncLocked: true,
          targetPatched: idx === 0,
          volume: 1,
          pan: 0,
          ...((t.metadata?.['cutcraft.track'] || {}) as Partial<TrackHeaderState>),
        },
      },
    } as OtioTrack;
  });

  return {
    OTIO_SCHEMA: 'Timeline.1',
    id: parsed.id || `timeline-${Date.now()}`,
    name: parsed.name || 'Imported OTIO Timeline',
    global_start_time: parsed.global_start_time || zeroTime(fps),
    tracks: {
      OTIO_SCHEMA: 'Stack.1',
      id: parsed.tracks.id || 'root-stack',
      name: parsed.tracks.name || 'tracks',
      children: tracks,
      effects: parsed.tracks.effects || [],
      markers: parsed.tracks.markers || [],
      metadata: parsed.tracks.metadata || {},
    },
    metadata: {
      ...parsed.metadata,
      'cutcraft.settings': settings,
      'cutcraft.mediaBin': parsed.metadata?.['cutcraft.mediaBin'] || [],
      'cutcraft.transcript': parsed.metadata?.['cutcraft.transcript'] || [],
      'cutcraft.markers': parsed.metadata?.['cutcraft.markers'] || [],
      'cutcraft.version': '1.0.0',
    },
  };
}

export function createGap(id: string, durationFrames: number, fps: number): OtioGap {
  return {
    OTIO_SCHEMA: 'Gap.1',
    id,
    name: 'Gap',
    source_range: timeRange(zeroTime(fps), rationalTime(Math.max(1, durationFrames), fps)),
    effects: [],
    markers: [],
    metadata: {},
  };
}
