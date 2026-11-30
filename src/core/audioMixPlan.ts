/**
 * Pure zero-DOM Audio Mixdown Planning Helpers.
 * Shared by live Web Audio playback and `OfflineAudioContext` export so
 * overlapping dialogue auto-ducking envelopes, clip anti-click micro-fades,
 * and Speed Ramp playbackRate automation stay 100% deterministic and aligned.
 */

import { SpeedRampConfig, evaluateSpeedAtNormalizedTime } from './speedRamp';

export interface TimeWindow {
  start: number;
  end: number;
}

export interface GainAutomationPoint {
  timeSec: number;
  gain: number;
  ramp: 'set' | 'linear';
}

export interface PlaybackRatePoint {
  timeSec: number;
  rate: number;
}

/**
 * Sort and merge overlapping or near-adjacent time windows (within `bridgeGapSec`)
 * so Web Audio `AudioParam` automation is always strictly monotonic and glitch-free.
 */
export function mergeOverlappingWindows(
  windows: TimeWindow[],
  bridgeGapSec = 0.16
): TimeWindow[] {
  const valid = windows
    .filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start + 0.01)
    .map((w) => ({ start: Math.max(0, w.start), end: Math.max(0, w.end) }))
    .sort((a, b) => a.start - b.start || a.end - b.end);

  if (valid.length === 0) return [];

  const merged: TimeWindow[] = [{ ...valid[0] }];
  const gap = Math.max(0, bridgeGapSec);
  for (let i = 1; i < valid.length; i++) {
    const cur = valid[i];
    const last = merged[merged.length - 1];
    if (cur.start <= last.end + gap) {
      if (cur.end > last.end) last.end = cur.end;
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

/**
 * Compute a strictly monotonic sequence of gain automation points for a clip
 * spanning `[clipStart, clipEnd]`, including 10ms anti-click fade-in/out edges
 * and smooth auto-ducking (-10dB by default) under merged dialogue windows.
 */
export function buildClipGainEnvelope(
  clipStart: number,
  clipEnd: number,
  baseGain: number,
  dialogueWindows: TimeWindow[],
  enableAutoDuck: boolean,
  duckAttenuation = 0.316 // ~ -10 dB
): GainAutomationPoint[] {
  const safeStart = Math.max(0, Number.isFinite(clipStart) ? clipStart : 0);
  const safeEnd = Math.max(safeStart + 0.02, Number.isFinite(clipEnd) ? clipEnd : safeStart + 0.02);
  const safeBase = Math.max(0, Math.min(2, Number.isFinite(baseGain) ? baseGain : 1));
  const dur = safeEnd - safeStart;
  const edgeFade = Math.min(0.012, dur * 0.25);

  const points: GainAutomationPoint[] = [];
  const pushPoint = (timeSec: number, gain: number, ramp: 'set' | 'linear') => {
    const t = Math.max(safeStart, Math.min(safeEnd, timeSec));
    const g = Math.max(0.0001, Math.min(2, gain));
    if (points.length > 0 && t < points[points.length - 1].timeSec) {
      return; // enforce strict monotonicity
    }
    if (points.length > 0 && Math.abs(t - points[points.length - 1].timeSec) < 1e-5) {
      points[points.length - 1] = { timeSec: t, gain: g, ramp };
      return;
    }
    points.push({ timeSec: t, gain: g, ramp });
  };

  const mergedDialogue = enableAutoDuck ? mergeOverlappingWindows(dialogueWindows, 0.16) : [];
  const clippedDialogue = mergedDialogue
    .map((w) => ({ start: Math.max(safeStart, w.start), end: Math.min(safeEnd, w.end) }))
    .filter((w) => w.end > w.start + 0.04);

  const duckGain = safeBase * Math.max(0.05, Math.min(1, duckAttenuation));
  const startsDucked = clippedDialogue.length > 0 && clippedDialogue[0].start <= safeStart + edgeFade;

  // Anti-click fade-in
  pushPoint(safeStart, 0.0001, 'set');
  pushPoint(safeStart + edgeFade, startsDucked ? duckGain : safeBase, 'linear');

  for (const win of clippedDialogue) {
    const attackStart = Math.max(safeStart + edgeFade, win.start - 0.1);
    const duckReached = Math.min(safeEnd - edgeFade, Math.max(attackStart + 0.02, win.start + 0.03));
    const holdEnd = Math.min(safeEnd - edgeFade, Math.max(duckReached, win.end - 0.03));
    const releaseEnd = Math.min(safeEnd - edgeFade, win.end + 0.16);

    if (attackStart > safeStart + edgeFade) {
      pushPoint(attackStart, safeBase, 'set');
    }
    pushPoint(duckReached, duckGain, 'linear');
    pushPoint(holdEnd, duckGain, 'set');
    if (releaseEnd < safeEnd - edgeFade) {
      pushPoint(releaseEnd, safeBase, 'linear');
    }
  }

  // Anti-click fade-out at clip boundary
  const lastGain = points.length > 0 ? points[points.length - 1].gain : safeBase;
  if (safeEnd - edgeFade > points[points.length - 1].timeSec) {
    pushPoint(safeEnd - edgeFade, lastGain, 'set');
  }
  pushPoint(safeEnd, 0.0001, 'linear');

  return points;
}

/**
 * Sample a clip's `SpeedRampConfig` into strictly chronological `playbackRate`
 * automation points across `[clipStart, clipEnd]` so live Web Audio preview and
 * `OfflineAudioContext` export accelerate/decelerate identically.
 */
export function buildSpeedRampAudioAutomation(
  clipStart: number,
  clipEnd: number,
  baseSpeed: number,
  ramp?: SpeedRampConfig,
  samples = 16
): PlaybackRatePoint[] {
  const safeStart = Math.max(0, Number.isFinite(clipStart) ? clipStart : 0);
  const safeEnd = Math.max(safeStart + 0.02, Number.isFinite(clipEnd) ? clipEnd : safeStart + 0.02);
  const safeBase = Math.max(0.25, Math.min(4, Number.isFinite(baseSpeed) ? baseSpeed : 1));

  if (!ramp || !ramp.enabled || ramp.points.length < 2) {
    return [{ timeSec: safeStart, rate: safeBase }];
  }

  const count = Math.max(4, Math.min(64, Math.round(samples)));
  const dur = safeEnd - safeStart;
  const out: PlaybackRatePoint[] = [];
  for (let i = 0; i <= count; i++) {
    const tNorm = i / count;
    const rampMult = evaluateSpeedAtNormalizedTime(ramp, tNorm);
    const rate = Math.max(0.25, Math.min(4, Number((safeBase * rampMult).toFixed(4))));
    out.push({
      timeSec: safeStart + tNorm * dur,
      rate,
    });
  }
  return out;
}
