import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  CodecSupportMatrix,
  resolveExportPlan,
  resolveMediaRecorderFallbackPlan,
} from './codecNegotiation';
import {
  buildClipGainEnvelope,
  buildSpeedRampAudioAutomation,
  mergeOverlappingWindows,
} from './audioMixPlan';
import { NTK_COMPOSITOR_WGSL } from './wgslPipeline';
import { buildBuiltIn3dLut, sampleCubeLut } from './cubeLut';
import { detectBeatMarkersFromPcm, detectBeatMarkersFromPeaks } from './beatDetect';
import {
  createSpeedRampFromPreset,
  evaluateSpeedAtNormalizedTime,
  mapTimelineFrameToSourceFrame,
} from './speedRamp';
import { parseSRT, parseVTT } from './srt';
import { CommandStore } from './commandStore';
import { BUILT_IN_PRESETS } from './presetRegistry';
import { createSeedTimeline } from './seedProject';
import { getTimelineTracks, OtioClip } from './otioSchema';

// ============================================================================
// 1. WebCodecs Codec & Container Fallback Negotiation
// ============================================================================

test('resolveExportPlan selects MP4 (H.264 High + AAC) with no fallback when fully supported', () => {
  const support: CodecSupportMatrix = {
    hasWebCodecsVideo: true,
    hasWebCodecsAudio: true,
    video: {
      'avc1.640028': true,
      'avc1.42001f': true,
      'vp09.00.10.08': true,
      vp8: true,
    },
    audio: {
      'mp4a.40.2': true,
      opus: true,
    },
  };
  const plan = resolveExportPlan('mp4', support, true);
  assert.ok(plan);
  assert.equal(plan.resolvedContainer, 'mp4');
  assert.equal(plan.videoCodec, 'avc1.640028');
  assert.equal(plan.audioCodec, 'mp4a.40.2');
  assert.equal(plan.fileExtension, 'mp4');
  assert.equal(plan.muxerEngine, 'mp4-muxer');
  assert.equal(plan.fallbackOccurred, false);
  assert.equal(plan.fallbackReason, null);
});

test('resolveExportPlan gracefully falls back from MP4 to WebM (VP9 + Opus) when AAC is unavailable (Firefox/Linux)', () => {
  const support: CodecSupportMatrix = {
    hasWebCodecsVideo: true,
    hasWebCodecsAudio: true,
    video: {
      'avc1.640028': false,
      'avc1.42001f': true,
      'vp09.00.10.08': true,
      vp8: true,
    },
    audio: {
      'mp4a.40.2': false,
      opus: true,
    },
  };
  const plan = resolveExportPlan('mp4', support, true);
  assert.ok(plan);
  assert.equal(plan.requestedContainer, 'mp4');
  assert.equal(plan.resolvedContainer, 'webm');
  assert.equal(plan.videoCodec, 'vp09.00.10.08');
  assert.equal(plan.audioCodec, 'opus');
  assert.equal(plan.fileExtension, 'webm');
  assert.equal(plan.muxerEngine, 'webm-muxer');
  assert.equal(plan.fallbackOccurred, true);
  assert.match(plan.fallbackReason || '', /AAC/i);
});

test('resolveExportPlan prefers VP9 Level 4.1 (vp09.00.41.08) over Level 1.0 when both are supported', () => {
  const support: CodecSupportMatrix = {
    hasWebCodecsVideo: true,
    hasWebCodecsAudio: true,
    video: {
      'avc1.42001f': true,
      'vp09.00.41.08': true,
      'vp09.00.10.08': true,
      vp8: true,
    },
    audio: {
      'mp4a.40.2': false,
      opus: true,
    },
  };
  const plan = resolveExportPlan('mp4', support, true);
  assert.ok(plan);
  assert.equal(plan.resolvedContainer, 'webm');
  assert.equal(plan.videoCodec, 'vp09.00.41.08');
  assert.equal(plan.audioCodec, 'opus');
});

test('resolveExportPlan handles video-only MP4 fallback when AudioEncoder is unavailable', () => {
  const support: CodecSupportMatrix = {
    hasWebCodecsVideo: true,
    hasWebCodecsAudio: false,
    video: { 'avc1.42001f': true },
    audio: {},
  };
  const plan = resolveExportPlan('mp4', support, true);
  assert.ok(plan);
  assert.equal(plan.resolvedContainer, 'mp4');
  assert.equal(plan.videoCodec, 'avc1.42001f');
  assert.equal(plan.audioCodec, 'none');
  assert.equal(plan.fallbackOccurred, true);
  assert.match(plan.fallbackReason || '', /video-only/i);
});

test('resolveExportPlan falls back from WebM to MP4 when only H.264 is available', () => {
  const support: CodecSupportMatrix = {
    hasWebCodecsVideo: true,
    hasWebCodecsAudio: true,
    video: { 'avc1.42001f': true, 'vp09.00.10.08': false, vp8: false },
    audio: { 'mp4a.40.2': true, opus: false },
  };
  const plan = resolveExportPlan('webm', support, true);
  assert.ok(plan);
  assert.equal(plan.resolvedContainer, 'mp4');
  assert.equal(plan.fileExtension, 'mp4');
  assert.equal(plan.fallbackOccurred, true);
});

test('resolveMediaRecorderFallbackPlan matches file extension to chosen MediaRecorder MIME', () => {
  const webmFallback = resolveMediaRecorderFallbackPlan('mp4', 'video/webm;codecs=vp9');
  assert.equal(webmFallback.resolvedContainer, 'webm');
  assert.equal(webmFallback.fileExtension, 'webm');
  assert.equal(webmFallback.fallbackOccurred, true);

  const mp4Fallback = resolveMediaRecorderFallbackPlan('mp4', 'video/mp4');
  assert.equal(mp4Fallback.resolvedContainer, 'mp4');
  assert.equal(mp4Fallback.fileExtension, 'mp4');
});

// ============================================================================
// 2. Audio Mixdown Planning (Overlapping Auto-Ducking, Edge Fades, Speed Ramp)
// ============================================================================

test('mergeOverlappingWindows merges unsorted, overlapping, and tightly spaced dialogue windows', () => {
  const merged = mergeOverlappingWindows(
    [
      { start: 4.0, end: 6.0 },
      { start: 1.0, end: 2.5 },
      { start: 2.2, end: 3.1 },
      { start: 3.2, end: 3.9 }, // within default 0.16s bridge gap of 3.1 and 4.0
      { start: 8.0, end: 9.5 },
    ],
    0.16
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].start, 1.0);
  assert.equal(merged[0].end, 6.0);
  assert.equal(merged[1].start, 8.0);
  assert.equal(merged[1].end, 9.5);
});

test('buildClipGainEnvelope produces strictly monotonic timestamps with anti-click fades and merged ducking', () => {
  const pts = buildClipGainEnvelope(
    0,
    10,
    1.0,
    [
      { start: 2.0, end: 4.0 },
      { start: 3.5, end: 5.5 }, // overlaps previous window
    ],
    true
  );
  assert.ok(pts.length >= 6);
  // Starts near 0 and fades out to near 0 at clip boundaries
  assert.ok(pts[0].gain <= 0.001);
  assert.ok(pts[pts.length - 1].gain <= 0.001);
  // Strictly non-decreasing timeSec so Web Audio AudioParam never throws
  for (let i = 1; i < pts.length; i++) {
    assert.ok(
      pts[i].timeSec >= pts[i - 1].timeSec,
      `Non-monotonic gain envelope at index ${i}: ${pts[i].timeSec} < ${pts[i - 1].timeSec}`
    );
  }
  // Confirm ducking attenuation (~0.316) is present inside the merged 2..5.5s dialogue region
  assert.ok(pts.some((p) => p.timeSec > 2.0 && p.timeSec < 5.5 && p.gain < 0.4));
});

test('buildSpeedRampAudioAutomation samples speed ramp curves into bounded playbackRate automation', () => {
  const heroRamp = createSpeedRampFromPreset('hero-moment');
  const pts = buildSpeedRampAudioAutomation(2, 6, 1.0, heroRamp, 16);
  assert.equal(pts.length, 17);
  assert.equal(pts[0].timeSec, 2);
  assert.equal(pts[pts.length - 1].timeSec, 6);
  // Hero moment speeds up on approach/exit (>1.5x) and slows down in the middle (<0.6x)
  const midRate = pts[Math.floor(pts.length / 2)].rate;
  const maxRate = Math.max(...pts.map((p) => p.rate));
  assert.ok(midRate < 0.6, `Expected slowed middle rate, got ${midRate}`);
  assert.ok(maxRate > 1.5, `Expected ramped peak rate > 1.5x, got ${maxRate}`);
  for (const p of pts) {
    assert.ok(p.rate >= 0.25 && p.rate <= 4.0);
  }
});

// ============================================================================
// 3. WGSL / Native Rust Shader Parity & 3D LUT Hardening
// ============================================================================

test('Browser WGSL and native Rust compositor.wgsl share half-texel 3D LUT mapping and triangular dither', () => {
  const rustWgslPath = path.resolve(
    process.cwd(),
    'native-antigravity/crates/nle-render/shaders/compositor.wgsl'
  );
  const rustWgsl = fs.readFileSync(rustWgslPath, 'utf8');

  for (const [label, src] of [
    ['Browser WGSL', NTK_COMPOSITOR_WGSL],
    ['Rust wgpu WGSL', rustWgsl],
  ] as const) {
    assert.ok(src.includes('textureDimensions('), `${label} missing dynamic 3D LUT dim`);
    assert.ok(
      src.includes('lutScale') && src.includes('lutOffset'),
      `${label} missing half-texel 3D LUT scale/offset`
    );
    assert.ok(
      src.includes('triDither'),
      `${label} missing anti-banding triangular dither`
    );
  }
});

test('sampleCubeLut clamps NaN, Infinity, negative, and HDR inputs safely and bleach-bypass stays monotonic', () => {
  const lut = buildBuiltIn3dLut('bleach-bypass');

  const nanOut = sampleCubeLut(lut, Number.NaN, Number.POSITIVE_INFINITY, -0.5);
  for (const ch of nanOut) {
    assert.ok(Number.isFinite(ch) && ch >= 0 && ch <= 1);
  }

  const hdrOut = sampleCubeLut(lut, 3.2, 1.8, 5.0);
  for (const ch of hdrOut) {
    assert.ok(Number.isFinite(ch) && ch >= 0 && ch <= 1);
  }

  // Smooth monotonic grayscale progression across bleach-bypass LUT
  let prev = -1;
  for (let i = 0; i <= 16; i++) {
    const v = i / 16;
    const [r] = sampleCubeLut(lut, v, v, v);
    assert.ok(r >= prev - 1e-4, `Bleach bypass inverted at step ${i}: ${r} < ${prev}`);
    prev = r;
  }
});

// ============================================================================
// 4. Edge-Case Hardening: Beat Detection, Speed Ramp, SRT/VTT Captions
// ============================================================================

test('beatDetect returns 0 beats for silent/near-zero audio and handles NaN/negative offsets safely', () => {
  const silentPeaks = new Array(160).fill(0);
  assert.equal(detectBeatMarkersFromPeaks(silentPeaks, 0, 300, 30).beatFrames.length, 0);

  const silentPcm = new Float32Array(48000 * 3);
  assert.equal(detectBeatMarkersFromPcm(silentPcm, 48000, -10, 30).beatFrames.length, 0);

  const dirtyPeaks = [Number.NaN, Number.POSITIVE_INFINITY, -5, 0, 0.0001];
  assert.equal(detectBeatMarkersFromPeaks(dirtyPeaks, -5, 150, 30).beatFrames.length, 0);
});

test('speedRamp sanitizes unsorted, duplicate, NaN, and extreme speed points safely', () => {
  const dirtyConfig = {
    enabled: true,
    presetId: 'custom' as const,
    preserveAudioPitch: true,
    points: [
      { normalizedTime: 1.5, speed: 99, easing: 'linear' as const },
      { normalizedTime: Number.NaN, speed: -5, easing: 'ease-in-out' as const },
      { normalizedTime: 0.5, speed: Number.POSITIVE_INFINITY, easing: 'ease-in' as const },
      { normalizedTime: 0.5, speed: 0.01, easing: 'ease-out' as const },
    ],
  };
  const s = evaluateSpeedAtNormalizedTime(dirtyConfig, 0.5);
  assert.ok(Number.isFinite(s) && s >= 0.15 && s <= 6.0);

  // Zero/1-frame duration never divides by zero
  assert.equal(mapTimelineFrameToSourceFrame(0, 0, 1.0, dirtyConfig), 0);
  assert.equal(mapTimelineFrameToSourceFrame(0, 1, 1.0, dirtyConfig), 0);
});

test('SRT and VTT parsers strip BOM, handle CRLF, skip REGION/NOTE blocks, and reject malformed timestamps', () => {
  const dirtySrt = [
    '\uFEFF1',
    '00:00:01,000 --> 00:00:03,500',
    'Valid opening line',
    '',
    '2',
    'NOT_A_TIMESTAMP --> 99:99:99,999',
    'Should be skipped cleanly',
    '',
    '3',
    '00:00:04,000 --> 00:00:06,000',
    'Second valid line',
  ].join('\r\n');

  const srtSegs = parseSRT(dirtySrt, 30);
  assert.equal(srtSegs.length, 2);
  assert.equal(srtSegs[0].text, 'Valid opening line');
  assert.equal(srtSegs[1].text, 'Second valid line');

  const dirtyVtt = [
    '\uFEFFWEBVTT',
    '',
    'REGION',
    'id:top',
    'width:50%',
    '',
    'NOTE comment block',
    '',
    '00:01.500 --> 00:03.000 align:center',
    'Clean VTT caption',
    '',
    'bad --> bad',
    'Skip malformed cue',
  ].join('\n');

  const vttSegs = parseVTT(dirtyVtt, 30);
  assert.equal(vttSegs.length, 1);
  assert.equal(vttSegs[0].text, 'Clean VTT caption');
  assert.equal(vttSegs[0].start.value, 45);
  assert.equal(vttSegs[0].end.value, 90);
});

// ============================================================================
// 5. Multi-Clip Undo/Redo Invariant Across Phase 2/3 Commands
// ============================================================================

test('CommandStore preserves exact timeline state across multi-clip preset, speed ramp, adjustment layer, and keymap Undo/Redo', () => {
  const initial = createSeedTimeline();
  const initialSnapshot = JSON.stringify(initial);
  const store = new CommandStore(initial);

  const v1 = getTimelineTracks(store.getState()).find(
    (t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V1'
  );
  assert.ok(v1);
  const firstClip = v1.children.find((c): c is OtioClip => c.OTIO_SCHEMA === 'Clip.2');
  assert.ok(firstClip);

  const colorPreset = BUILT_IN_PRESETS.find((p) => p.category === 'color')!;
  const fxPreset = BUILT_IN_PRESETS.find((p) => p.category === 'cinematic')!;

  // 1. Apply preset stack item
  assert.equal(
    store.apply({
      type: 'ADD_PRESET_TO_STACK',
      clipId: firstClip.id,
      preset: colorPreset,
    }),
    true
  );
  // 2. Apply speed ramp
  const ramp = createSpeedRampFromPreset('bullet-time');
  assert.equal(
    store.apply({
      type: 'SET_CLIP_SPEED_RAMP',
      clipId: firstClip.id,
      speedRamp: ramp,
    }),
    true
  );
  // 3. Add adjustment layer
  assert.equal(
    store.apply({
      type: 'ADD_ADJUSTMENT_LAYER',
      name: 'Master Film Grade',
      startFrame: 0,
      durationFrames: 90,
      initialPreset: fxPreset,
    }),
    true
  );
  // 4. Switch keymap profile
  assert.equal(
    store.apply({
      type: 'SET_SHORTCUT_PROFILE',
      profile: 'davinci',
    }),
    true
  );

  const finalSnapshot = JSON.stringify(store.getState());
  assert.notEqual(finalSnapshot, initialSnapshot);

  // Undo all 4 operations -> exact match to initial state
  assert.equal(store.undo(), true);
  assert.equal(store.undo(), true);
  assert.equal(store.undo(), true);
  assert.equal(store.undo(), true);
  assert.equal(JSON.stringify(store.getState()), initialSnapshot);

  // Redo all 4 operations -> exact match to final state
  assert.equal(store.redo(), true);
  assert.equal(store.redo(), true);
  assert.equal(store.redo(), true);
  assert.equal(store.redo(), true);
  assert.equal(JSON.stringify(store.getState()), finalSnapshot);
});
