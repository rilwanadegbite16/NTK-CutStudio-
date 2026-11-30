/**
 * Audio Beat & Transient Marker Detector.
 * Pure zero-DOM kernel module portable 1:1 to Rust (`nle-core`).
 *
 * Uses energy onset / spectral-flux peak picking with an adaptive local mean
 * threshold and refractory window to place snap-friendly timeline beat markers.
 */

import { OtioMarker } from './otioSchema';
import { rationalTime, timeRange } from './rationalTime';

export interface BeatDetectionResult {
  markers: OtioMarker[];
  estimatedBpm: number;
  beatFrames: number[];
}

/**
 * Detect rhythmic beats / transients from precomputed normalized waveform peaks [0..1].
 * Ideal for instant UI beat marking on both imported tracks and studio demo clips.
 */
export function detectBeatMarkersFromPeaks(
  peaks: number[],
  startFrame: number,
  durationFrames: number,
  fps: number,
  sensitivity = 0.65
): BeatDetectionResult {
  if (!peaks || peaks.length < 4 || durationFrames <= 0 || fps <= 0) {
    return { markers: [], estimatedBpm: 0, beatFrames: [] };
  }

  const n = peaks.length;
  // Compute positive half-wave rectified onset flux
  const flux = new Float32Array(n);
  for (let i = 1; i < n; i++) {
    const diff = peaks[i] - peaks[i - 1];
    flux[i] = diff > 0 ? diff : 0;
  }

  // Adaptive local threshold over sliding window
  const win = Math.max(2, Math.min(8, Math.floor(n / 12)));
  const threshMult = 1.85 - Math.max(0.1, Math.min(1, sensitivity)) * 0.75; // 1.1..1.77
  const minIntervalFrames = Math.max(4, Math.round(fps * 0.28)); // <= ~214 BPM max

  const beatFrames: number[] = [];
  let lastBeatFrame = -minIntervalFrames;

  for (let i = 1; i < n - 1; i++) {
    let localSum = 0;
    let count = 0;
    for (let j = Math.max(0, i - win); j <= Math.min(n - 1, i + win); j++) {
      localSum += flux[j];
      count++;
    }
    const localMean = count > 0 ? localSum / count : 0;
    const isPeak = flux[i] >= flux[i - 1] && flux[i] >= flux[i + 1];
    const aboveThresh = flux[i] > Math.max(0.035, localMean * threshMult);

    if (isPeak && aboveThresh) {
      const frameOffset = Math.round((i / n) * durationFrames);
      const absFrame = startFrame + frameOffset;
      if (absFrame - lastBeatFrame >= minIntervalFrames) {
        beatFrames.push(absFrame);
        lastBeatFrame = absFrame;
      }
    }
  }

  // Fallback rhythmic subdivision if waveform was nearly flat (e.g. ambient pad)
  if (beatFrames.length < 2 && durationFrames >= Math.round(fps * 1.2)) {
    const step = Math.max(8, Math.round(fps * 0.5)); // 120 BPM grid
    for (let f = startFrame; f < startFrame + durationFrames; f += step) {
      beatFrames.push(f);
    }
  }

  const estimatedBpm = estimateBpmFromFrames(beatFrames, fps);
  const markers: OtioMarker[] = beatFrames.map((frame, idx) => ({
    OTIO_SCHEMA: 'Marker.2',
    id: `beat-marker-${frame}-${idx}`,
    name: `Beat ${idx + 1}`,
    color: 'CYAN',
    marked_range: timeRange(rationalTime(frame, fps), rationalTime(1, fps)),
    metadata: {
      isBeat: true,
      beatIndex: idx + 1,
      estimatedBpm,
    },
  }));

  return { markers, estimatedBpm, beatFrames };
}

/**
 * Detect beats directly from decoded mono/interleaved Float32 PCM samples.
 * Computes short-time RMS energy frames (20ms hop) and delegates to onset peak picking.
 */
export function detectBeatMarkersFromPcm(
  samples: Float32Array,
  sampleRate: number,
  startFrame: number,
  fps: number,
  sensitivity = 0.65
): BeatDetectionResult {
  if (!samples || samples.length === 0 || sampleRate <= 0 || fps <= 0) {
    return { markers: [], estimatedBpm: 0, beatFrames: [] };
  }
  const hopSamples = Math.max(256, Math.round(sampleRate * 0.02)); // 20ms bins
  const bucketCount = Math.max(4, Math.floor(samples.length / hopSamples));
  const peaks: number[] = new Array(bucketCount);
  let maxRms = 0.0001;

  for (let b = 0; b < bucketCount; b++) {
    const start = b * hopSamples;
    const end = Math.min(samples.length, start + hopSamples);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const s = samples[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    peaks[b] = rms;
    if (rms > maxRms) maxRms = rms;
  }

  for (let b = 0; b < bucketCount; b++) {
    peaks[b] = peaks[b] / maxRms;
  }

  const durationFrames = Math.max(1, Math.round((samples.length / sampleRate) * fps));
  return detectBeatMarkersFromPeaks(peaks, startFrame, durationFrames, fps, sensitivity);
}

function estimateBpmFromFrames(beatFrames: number[], fps: number): number {
  if (beatFrames.length < 2 || fps <= 0) return 120;
  const intervals: number[] = [];
  for (let i = 1; i < beatFrames.length; i++) {
    const diff = beatFrames[i] - beatFrames[i - 1];
    if (diff > 0) intervals.push(diff);
  }
  if (intervals.length === 0) return 120;
  intervals.sort((a, b) => a - b);
  const medianFrames = intervals[Math.floor(intervals.length / 2)];
  const secPerBeat = medianFrames / fps;
  let bpm = 60 / Math.max(0.15, secPerBeat);
  while (bpm < 70) bpm *= 2;
  while (bpm > 180) bpm /= 2;
  return Math.round(bpm);
}
