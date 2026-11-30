import assert from 'node:assert/strict';
import test from 'node:test';
import { detectBeatMarkersFromPcm, detectBeatMarkersFromPeaks } from './beatDetect';
import { CommandStore } from './commandStore';
import { parseCubeLut } from './cubeLut';
import { computeEffectiveClipParams, findClipById } from './otioSchema';
import { BUILT_IN_PRESETS, evaluatePresetStack } from './presetRegistry';
import { createSeedTimeline } from './seedProject';
import {
  SPEED_RAMP_PRESETS,
  createSpeedRampFromPreset,
  evaluateSpeedAtNormalizedTime,
  mapTimelineFrameToSourceFrame,
} from './speedRamp';
import { parseSubtitles, parseVTT, serializeSRT, serializeVTT } from './srt';
import {
  NTK_COMPOSITOR_WGSL,
  WGSL_FULL_UNIFORM_BYTE_LENGTH,
  packFullWgslUniforms,
  packLut3dRgba8,
} from './wgslPipeline';

test('WGSL pipeline packs 128-byte uniform buffer and 3D RGBA8 LUT texture accurately', () => {
  assert.equal(WGSL_FULL_UNIFORM_BYTE_LENGTH, 128);
  assert.ok(NTK_COMPOSITOR_WGSL.includes('texture_3d<f32>'));
  assert.ok(NTK_COMPOSITOR_WGSL.includes('textureSampleLevel(lut3dTex, linearSampler'));

  // Identity fallback 2x2x2 LUT
  const fallback = packLut3dRgba8(null);
  assert.equal(fallback.size, 2);
  assert.equal(fallback.data.length, 2 * 2 * 2 * 4);
  assert.deepEqual(Array.from(fallback.data.slice(0, 4)), [0, 0, 0, 255]);
  assert.deepEqual(Array.from(fallback.data.slice(28, 32)), [255, 255, 255, 255]);

  // Custom 2x2x2 .cube LUT
  const parsed = parseCubeLut(`
    TITLE "Warm Test"
    LUT_3D_SIZE 2
    0.0 0.0 0.0
    1.0 0.0 0.0
    0.0 1.0 0.0
    1.0 1.0 0.0
    0.0 0.0 1.0
    1.0 0.0 1.0
    0.0 1.0 1.0
    1.0 0.8 0.6
  `);
  if (!parsed.ok) {
    assert.fail(parsed.error);
  }

  const packedLut = packLut3dRgba8(parsed.lut);
  assert.equal(packedLut.size, 2);
  assert.equal(packedLut.data[28], 255);
  assert.equal(packedLut.data[29], 204);
  assert.equal(packedLut.data[30], 153);
  assert.equal(packedLut.data[31], 255);

  // Full 128-byte uniform layout check
  const uniforms = packFullWgslUniforms({
    exposure: 0.25,
    contrast: 1.2,
    saturation: 1.15,
    temperature: -0.1,
    tint: 0.05,
    glow: 0.4,
    vignette: 0.5,
    grain: 0.15,
    sharpen: 0.3,
    rgbSplit: 0.22,
    opacity: 0.9,
    lutIntensity: 0.85,
    lift: [0.05, 0.0, -0.04],
    gamma: [1.05, 1.0, 0.95],
    gain: [1.1, 1.02, 0.96],
    width: 1920,
    height: 1080,
    frameIndex: 42,
    transitionCode: 0,
    transitionProgress: 0,
    mask: {
      enabled: true,
      shape: 'circle',
      centerX: 0.5,
      centerY: 0.5,
      width: 0.35,
      height: 0.35,
      feather: 0.12,
      rotationDeg: 0,
      invert: true,
    },
  });

  assert.equal(uniforms.length, 32);
  assert.equal(uniforms.byteLength, 128);
  assert.ok(Math.abs(uniforms[0] - 0.25) < 1e-6); // exposure
  assert.ok(Math.abs(uniforms[11] - 0.85) < 1e-6); // lutIntensity
  assert.ok(Math.abs(uniforms[12] - 0.05) < 1e-6); // lift.r
  assert.equal(uniforms[24], 1); // mask shapeCode = circle (1)
  assert.ok(Math.abs(uniforms[30] - 0.12) < 1e-6); // mask feather
  assert.equal(uniforms[31], 1); // mask invertFlag = 1
});

test('Per-preset keyframing evaluates smoothly over frames and supports Undo/Redo', () => {
  const store = new CommandStore(createSeedTimeline());
  const clipId = 'clip-main-01';
  const lutPreset = BUILT_IN_PRESETS.find((p) => p.id === 'preset-cinema-teal-orange');
  assert.ok(lutPreset);

  store.apply({
    type: 'ADD_PRESET_TO_STACK',
    clipId,
    preset: lutPreset,
  });

  let found = findClipById(store.getState(), clipId);
  assert.ok(found);
  const stackItem = (found.clip.metadata['ntkcutstudio.presetStack'] || [])[0];
  assert.ok(stackItem);

  // Keyframe intensity from 10% at frame 0 to 100% at frame 60
  store.apply({
    type: 'SET_PRESET_KEYFRAME',
    clipId,
    itemId: stackItem.id,
    paramKey: 'intensity',
    frame: 0,
    value: 10,
    easing: 'linear',
  });
  store.apply({
    type: 'SET_PRESET_KEYFRAME',
    clipId,
    itemId: stackItem.id,
    paramKey: 'intensity',
    frame: 60,
    value: 100,
    easing: 'linear',
  });

  found = findClipById(store.getState(), clipId);
  assert.ok(found);
  const stack = found.clip.metadata['ntkcutstudio.presetStack'] || [];
  const evalStart = evaluatePresetStack(stack, 0, 120);
  const evalMid = evaluatePresetStack(stack, 30, 120);
  const evalEnd = evaluatePresetStack(stack, 60, 120);

  assert.ok(evalStart.activeLut && evalMid.activeLut && evalEnd.activeLut);
  assert.ok(evalStart.activeLut.intensity < evalMid.activeLut.intensity);
  assert.ok(evalMid.activeLut.intensity < evalEnd.activeLut.intensity);
  assert.ok(Math.abs(evalStart.activeLut.intensity - 0.1) < 0.05);
  assert.ok(Math.abs(evalEnd.activeLut.intensity - 1.0) < 0.05);

  // Undo second keyframe -> intensity becomes constant 0.1 across frames
  store.undo();
  found = findClipById(store.getState(), clipId);
  assert.ok(found);
  const afterUndo = evaluatePresetStack(
    found.clip.metadata['ntkcutstudio.presetStack'] || [],
    60,
    120
  );
  assert.ok(afterUndo.activeLut && Math.abs(afterUndo.activeLut.intensity - 0.1) < 0.05);

  // Redo restores ramp
  store.redo();
  found = findClipById(store.getState(), clipId);
  assert.ok(found);
  const afterRedo = evaluatePresetStack(
    found.clip.metadata['ntkcutstudio.presetStack'] || [],
    60,
    120
  );
  assert.ok(afterRedo.activeLut && Math.abs(afterRedo.activeLut.intensity - 1.0) < 0.05);
});

test('Speed Ramping presets integrate monotonically and round-trip via CommandStore', () => {
  assert.equal(SPEED_RAMP_PRESETS.length, 5);
  const hero = createSpeedRampFromPreset('hero-moment');
  assert.ok(hero.enabled);
  assert.ok(hero.preserveAudioPitch);

  // Hero Moment is normal/fast at edges and slow-mo in center (~0.35x)
  const startSpeed = evaluateSpeedAtNormalizedTime(hero, 0.0);
  const centerSpeed = evaluateSpeedAtNormalizedTime(hero, 0.5);
  const endSpeed = evaluateSpeedAtNormalizedTime(hero, 1.0);
  assert.ok(startSpeed >= 0.9);
  assert.ok(centerSpeed < 0.45);
  assert.ok(endSpeed > 1.4);

  // Source frame mapping must be strictly non-decreasing across the clip
  const totalFrames = 120;
  let prevSrc = -1;
  for (let f = 0; f <= totalFrames; f += 5) {
    const src = mapTimelineFrameToSourceFrame(f, totalFrames, 1.0, hero);
    assert.ok(src >= prevSrc, `Expected monotonic source frame at f=${f}: ${src} >= ${prevSrc}`);
    prevSrc = src;
  }

  // CommandStore integration + Undo
  const store = new CommandStore(createSeedTimeline());
  const clipId = 'clip-main-01';

  store.apply({ type: 'SET_CLIP_SPEED_RAMP', clipId, speedRamp: hero });
  let found = findClipById(store.getState(), clipId);
  assert.equal(found?.clip.metadata['cutcraft.pro'].speedRamp?.presetId, 'hero-moment');

  store.undo();
  found = findClipById(store.getState(), clipId);
  assert.equal(found?.clip.metadata['cutcraft.pro'].speedRamp, undefined);
});

test('Beat detection locates periodic transients from PCM and peaks and preserves manual markers', () => {
  const sampleRate = 8000;
  const durationSec = 4;
  const pcm = new Float32Array(sampleRate * durationSec);
  // Inject strong rhythmic impulses every 0.5 seconds (120 BPM)
  for (let beat = 0; beat < 8; beat++) {
    const idx = Math.floor((beat * 0.5 + 0.1) * sampleRate);
    for (let k = 0; k < 200 && idx + k < pcm.length; k++) {
      pcm[idx + k] = Math.sin(k * 0.25) * 0.95;
    }
  }

  const pcmResult = detectBeatMarkersFromPcm(pcm, sampleRate, 0, 30, 0.65);
  assert.ok(
    pcmResult.markers.length >= 4,
    `Expected >=4 detected beats, got ${pcmResult.markers.length}`
  );
  assert.ok(
    pcmResult.estimatedBpm >= 90 && pcmResult.estimatedBpm <= 150,
    `Unexpected BPM: ${pcmResult.estimatedBpm}`
  );
  assert.equal(pcmResult.markers[0].metadata.isBeat, true);

  // Peak array detection
  const peaks = Array.from({ length: 64 }, (_, i) => (i % 8 === 2 ? 0.95 : 0.12));
  const peakResult = detectBeatMarkersFromPeaks(peaks, 0, 300, 30, 0.65);
  assert.ok(peakResult.markers.length >= 4);

  // Applying beat markers preserves user manual markers and replaces prior auto-beat markers
  const store = new CommandStore(createSeedTimeline());
  store.apply({ type: 'ADD_MARKER', name: 'Manual Cue', frame: 10, color: 'YELLOW' });
  store.apply({
    type: 'APPLY_BEAT_MARKERS',
    markers: pcmResult.markers,
    clearPreviousBeats: true,
  });
  let markers = store.getState().metadata['cutcraft.markers'];
  assert.ok(markers.some((m) => m.name === 'Manual Cue'));
  assert.equal(markers.filter((m) => Boolean(m.metadata?.isBeat)).length, pcmResult.markers.length);

  // Replacing beats a second time keeps Manual Cue intact
  store.apply({
    type: 'APPLY_BEAT_MARKERS',
    markers: peakResult.markers.slice(0, 2),
    clearPreviousBeats: true,
  });
  markers = store.getState().metadata['cutcraft.markers'];
  assert.ok(markers.some((m) => m.name === 'Manual Cue'));
  assert.equal(markers.filter((m) => Boolean(m.metadata?.isBeat)).length, 2);
});

test('WebVTT (.vtt) and SRT (.srt) serialization, parsing, and caption block commands round-trip cleanly', () => {
  const store = new CommandStore(createSeedTimeline());
  const fps = store.getState().metadata['cutcraft.settings'].fps;

  store.apply({
    type: 'ADD_CAPTION_BLOCK',
    startFrame: 120,
    durationFrames: 60,
    text: 'Welcome to NTK CutStudio Phase 2!',
  });
  const segs = store.getState().metadata['cutcraft.transcript'];
  const added = segs.find((s) => s.text === 'Welcome to NTK CutStudio Phase 2!');
  assert.ok(added);

  const vtt = serializeVTT(segs);
  assert.ok(vtt.startsWith('WEBVTT'));
  assert.ok(vtt.includes('Welcome to NTK CutStudio Phase 2!'));

  const parsedVtt = parseVTT(vtt, fps);
  assert.equal(parsedVtt.length, segs.length);
  assert.ok(parsedVtt.some((s) => s.text === 'Welcome to NTK CutStudio Phase 2!'));

  // Parse WebVTT with speaker tags and short MM:SS.mmm timestamps via auto-detect
  const customVtt = `WEBVTT\n\n00:01.500 --> 00:04.250\n<v Host>Hello <b>world</b>!\n`;
  const autoParsed = parseSubtitles(customVtt, 30);
  assert.equal(autoParsed.length, 1);
  assert.equal(autoParsed[0].text, 'Hello world!');
  assert.equal(autoParsed[0].start.value, 45);

  // Auto-detect SRT as well
  const srt = serializeSRT(segs);
  const autoSrt = parseSubtitles(srt, fps);
  assert.equal(autoSrt.length, segs.length);

  // Delete caption block + Undo restores it
  store.apply({ type: 'DELETE_CAPTION_BLOCK', segmentId: added.id });
  assert.ok(!store.getState().metadata['cutcraft.transcript'].some((s) => s.id === added.id));
  store.undo();
  assert.ok(store.getState().metadata['cutcraft.transcript'].some((s) => s.id === added.id));
});

test('3-way Lift/Gamma/Gain and Clip Masking evaluate in computeEffectiveClipParams with Undo/Redo', () => {
  const store = new CommandStore(createSeedTimeline());
  const clipId = 'clip-main-01';

  store.apply({
    type: 'UPDATE_PRO_CLIP',
    clipId,
    color: {
      lift: [0.05, 0.0, -0.05],
      gamma: [1.08, 1.0, 0.94],
      gain: [1.12, 1.02, 0.92],
    },
  });
  store.apply({
    type: 'UPDATE_CLIP_MASK',
    clipId,
    mask: { enabled: true, shape: 'rectangle', width: 0.4, height: 0.3, feather: 0.08, invert: false },
  });

  const found = findClipById(store.getState(), clipId);
  assert.ok(found);
  const eff = computeEffectiveClipParams(found.clip, 0);
  assert.deepEqual(eff.color.lift, [0.05, 0.0, -0.05]);
  assert.deepEqual(eff.color.gain, [1.12, 1.02, 0.92]);
  assert.equal(eff.mask?.enabled, true);
  assert.equal(eff.mask?.shape, 'rectangle');

  store.undo();
  const afterUndo = findClipById(store.getState(), clipId);
  assert.ok(afterUndo);
  assert.equal(afterUndo.clip.metadata['cutcraft.pro'].mask, undefined);
});
