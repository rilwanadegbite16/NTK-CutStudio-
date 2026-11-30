/**
 * Deterministic audio-clock-anchored frame pacing logic.
 * Compares the Web Audio master clock (`AudioContext.currentTime` mapped to timeline seconds)
 * against the currently rendered frame PTS and decides whether to `hold`, `advance`, `drop`
 * late frames, or mark playback `ended`.
 *
 * Pure function — zero DOM dependencies, unit-tested via `node:test`.
 */

export type FramePacingAction = 'hold' | 'advance' | 'drop' | 'ended';

export interface FramePacingDecision {
  action: FramePacingAction;
  targetFrame: number;
  /** Signed drift between audio clock and current frame PTS in milliseconds */
  ptsDriftMs: number;
  /** Number of intermediate frames skipped when action === 'drop' */
  droppedFrames: number;
}

/**
 * Compute exact deterministic frame pacing against the Web Audio master clock.
 *
 * - `ended`: audio clock reached or exceeded the timeline end (`totalFrames`)
 * - `hold`: audio clock has not yet reached the PTS of `currentRenderedFrame + 1`
 * - `advance`: audio clock progressed by exactly 1 frame (normal 1:1 cadence)
 * - `drop`: audio clock ran ahead by >= 2 frames (skip intermediate frames cleanly to stay A/V synced)
 */
export function computeFramePacing(
  audioTimeSec: number,
  currentRenderedFrame: number,
  fps: number,
  totalFrames: number
): FramePacingDecision {
  const safeFps = fps > 0 ? fps : 30;
  const clampedTime = Math.max(0, Number.isFinite(audioTimeSec) ? audioTimeSec : 0);
  const currentPtsSec = currentRenderedFrame / safeFps;
  const ptsDriftMs = Math.round((clampedTime - currentPtsSec) * 1000 * 100) / 100;

  // Use small epsilon (1e-6) so exact integer frame boundaries don't jitter due to IEEE-754 division
  const exactTargetFrame = Math.floor(clampedTime * safeFps + 1e-6);

  if (totalFrames > 0 && exactTargetFrame >= totalFrames) {
    return {
      action: 'ended',
      targetFrame: totalFrames,
      ptsDriftMs,
      droppedFrames: Math.max(0, totalFrames - currentRenderedFrame - 1),
    };
  }

  const delta = exactTargetFrame - currentRenderedFrame;

  if (delta <= 0) {
    return {
      action: 'hold',
      targetFrame: currentRenderedFrame,
      ptsDriftMs,
      droppedFrames: 0,
    };
  }

  if (delta === 1) {
    return {
      action: 'advance',
      targetFrame: exactTargetFrame,
      ptsDriftMs,
      droppedFrames: 0,
    };
  }

  return {
    action: 'drop',
    targetFrame: exactTargetFrame,
    ptsDriftMs,
    droppedFrames: delta - 1,
  };
}
