/**
 * Deterministic Speed Ramping engine (CapCut / Premiere Pro / DaVinci Resolve style).
 * Pure zero-DOM kernel module portable 1:1 to Rust (`nle-core`).
 *
 * Uses monotonic trapezoidal integration across control points so scrubbing
 * and WebCodecs export map every timeline frame to an exact source frame.
 */

import { EasingMode, evaluateEasing } from './otioSchema';

export type SpeedRampPresetId =
  | 'custom'
  | 'montage'
  | 'hero-moment'
  | 'bullet-time'
  | 'flash-in'
  | 'jump-out';

export interface SpeedRampPoint {
  /** Normalized position within clip duration [0..1] */
  normalizedTime: number;
  /** Instantaneous playback speed multiplier [0.15..6.0] */
  speed: number;
  easing: EasingMode;
}

export interface SpeedRampConfig {
  enabled: boolean;
  presetId: SpeedRampPresetId;
  /** Keep vocal pitch natural when speeding up or slowing down */
  preserveAudioPitch: boolean;
  points: SpeedRampPoint[];
}

export interface SpeedRampPresetDef {
  id: Exclude<SpeedRampPresetId, 'custom'>;
  name: string;
  shortDesc: string;
  points: SpeedRampPoint[];
}

export const SPEED_RAMP_PRESETS: SpeedRampPresetDef[] = [
  {
    id: 'montage',
    name: 'Montage',
    shortDesc: 'Fast intro -> smooth slow highlight -> energetic exit.',
    points: [
      { normalizedTime: 0, speed: 2.2, easing: 'ease-in-out' },
      { normalizedTime: 0.25, speed: 0.65, easing: 'ease-in-out' },
      { normalizedTime: 0.72, speed: 0.65, easing: 'ease-in-out' },
      { normalizedTime: 1, speed: 2.4, easing: 'linear' },
    ],
  },
  {
    id: 'hero-moment',
    name: 'Hero Moment',
    shortDesc: 'Normal pace dropping smoothly into 0.35x dramatic slow-motion.',
    points: [
      { normalizedTime: 0, speed: 1.0, easing: 'ease-in-out' },
      { normalizedTime: 0.3, speed: 0.35, easing: 'ease-in-out' },
      { normalizedTime: 0.75, speed: 0.35, easing: 'ease-in-out' },
      { normalizedTime: 1, speed: 1.6, easing: 'linear' },
    ],
  },
  {
    id: 'bullet-time',
    name: 'Bullet Time',
    shortDesc: 'Rapid ramp into ultra-slow 0.25x center freeze-glide.',
    points: [
      { normalizedTime: 0, speed: 2.8, easing: 'ease-out' },
      { normalizedTime: 0.22, speed: 0.25, easing: 'ease-in-out' },
      { normalizedTime: 0.78, speed: 0.25, easing: 'ease-in' },
      { normalizedTime: 1, speed: 2.8, easing: 'linear' },
    ],
  },
  {
    id: 'flash-in',
    name: 'Flash In',
    shortDesc: 'Punchy 2.6x speed-in settling cleanly to 1.0x real-time.',
    points: [
      { normalizedTime: 0, speed: 2.6, easing: 'ease-out' },
      { normalizedTime: 0.32, speed: 1.0, easing: 'linear' },
      { normalizedTime: 1, speed: 1.0, easing: 'linear' },
    ],
  },
  {
    id: 'jump-out',
    name: 'Jump Out',
    shortDesc: 'Steady 1.0x shot accelerating smoothly to 2.8x transition exit.',
    points: [
      { normalizedTime: 0, speed: 1.0, easing: 'linear' },
      { normalizedTime: 0.68, speed: 1.0, easing: 'ease-in' },
      { normalizedTime: 1, speed: 2.8, easing: 'linear' },
    ],
  },
];

export function createSpeedRampFromPreset(
  presetId: Exclude<SpeedRampPresetId, 'custom'>,
  preserveAudioPitch = true
): SpeedRampConfig {
  const def = SPEED_RAMP_PRESETS.find((p) => p.id === presetId) || SPEED_RAMP_PRESETS[0];
  return {
    enabled: true,
    presetId: def.id,
    preserveAudioPitch,
    points: def.points.map((pt) => ({ ...pt })),
  };
}

function clampSpeed(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.max(0.15, Math.min(6, v));
}

function clampNormTime(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

/** Evaluate instantaneous playback speed at normalized clip time `t` in [0..1]. */
export function evaluateSpeedAtNormalizedTime(
  ramp: SpeedRampConfig | undefined,
  normalizedTime: number
): number {
  if (!ramp || !ramp.enabled || !Array.isArray(ramp.points) || ramp.points.length === 0) return 1;
  const sorted = ramp.points
    .map((pt) => ({
      normalizedTime: clampNormTime(pt.normalizedTime),
      speed: clampSpeed(pt.speed),
      easing: pt.easing || 'linear',
    }))
    .sort((a, b) => a.normalizedTime - b.normalizedTime);

  const t = clampNormTime(normalizedTime);
  if (t <= sorted[0].normalizedTime) return sorted[0].speed;
  if (t >= sorted[sorted.length - 1].normalizedTime) {
    return sorted[sorted.length - 1].speed;
  }
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (t >= a.normalizedTime && t <= b.normalizedTime) {
      const span = b.normalizedTime - a.normalizedTime;
      if (span <= 1e-6) return b.speed;
      const localT = (t - a.normalizedTime) / span;
      const eased = evaluateEasing(localT, a.easing);
      return clampSpeed(a.speed + (b.speed - a.speed) * eased);
    }
  }
  return 1;
}

/**
 * Map a local timeline frame within a clip to its exact monotonic source frame
 * using trapezoidal integration over `baseSpeed * rampSpeed(t)`.
 */
export function mapTimelineFrameToSourceFrame(
  localFrame: number,
  clipDurationFrames: number,
  baseSpeed: number,
  ramp?: SpeedRampConfig
): number {
  const clampedFrame = Number.isFinite(localFrame) ? Math.max(0, localFrame) : 0;
  const safeBase = clampSpeed(baseSpeed || 1);
  if (
    !ramp ||
    !ramp.enabled ||
    !Array.isArray(ramp.points) ||
    ramp.points.length < 2 ||
    !Number.isFinite(clipDurationFrames) ||
    clipDurationFrames <= 1
  ) {
    return clampedFrame * safeBase;
  }

  const dur = Math.max(1, clipDurationFrames);
  const targetT = Math.min(1, clampedFrame / dur);
  const steps = Math.max(16, Math.min(256, Math.ceil(clampedFrame)));
  const dt = targetT / steps;

  let integral = 0;
  let prevSpeed = evaluateSpeedAtNormalizedTime(ramp, 0);
  for (let i = 1; i <= steps; i++) {
    const curT = i * dt;
    const curSpeed = evaluateSpeedAtNormalizedTime(ramp, curT);
    integral += 0.5 * (prevSpeed + curSpeed) * dt;
    prevSpeed = curSpeed;
  }

  return integral * dur * safeBase;
}
