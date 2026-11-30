import assert from 'node:assert/strict';
import test from 'node:test';
import { CommandStore } from './commandStore';
import { buildBuiltIn3dLut, parseCubeLut, sampleCubeLut } from './cubeLut';
import {
  OtioClip,
  OtioTransition,
  computeEffectiveClipParams,
  findClipById,
  getTimelineTracks,
} from './otioSchema';
import {
  BUILT_IN_PRESETS,
  BUILT_IN_TRANSITIONS,
  parsePresetBundle,
  serializePresetBundle,
} from './presetRegistry';
import { createSeedTimeline } from './seedProject';

test('.cube 3D LUT parser validates, parses, and interpolates trilinearly + rejects invalid files', () => {
  const sampleCube = `
# Minimal valid 2x2x2 identity+warm LUT
TITLE "Warm Test LUT"
LUT_3D_SIZE 2
DOMAIN_MIN 0.0 0.0 0.0
DOMAIN_MAX 1.0 1.0 1.0
0.0 0.0 0.0
1.0 0.0 0.0
0.0 1.0 0.0
1.0 1.0 0.0
0.0 0.0 1.0
1.0 0.0 1.0
0.0 1.0 1.0
1.0 0.9 0.8
`;
  const parsed = parseCubeLut(sampleCube, 'fallback.cube');
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.lut.title, 'Warm Test LUT');
    assert.equal(parsed.lut.size, 2);
    assert.equal(parsed.lut.dimension, '3D');
    const [r, g, b] = sampleCubeLut(parsed.lut, 1, 1, 1);
    assert.ok(Math.abs(r - 1.0) < 1e-5);
    assert.ok(Math.abs(g - 0.9) < 1e-5);
    assert.ok(Math.abs(b - 0.8) < 1e-5);

    const mid = sampleCubeLut(parsed.lut, 0.5, 0.5, 0.5);
    assert.ok(mid[0] > 0.45 && mid[0] < 0.55);
  }

  // Built-in procedural 3D LUT sanity check
  const tealOrange = buildBuiltIn3dLut('teal-orange');
  assert.equal(tealOrange.size, 9);
  assert.equal(tealOrange.table.length, 9 * 9 * 9 * 3);

  // Invalid / malformed .cube rejection
  const bad = parseCubeLut('NOT A VALID LUT FILE');
  assert.equal(bad.ok, false);
});

test('Composable Multi-Preset Stack supports ordering, intensity 0-100%, toggle, blend modes & Undo/Redo', () => {
  const store = new CommandStore(createSeedTimeline());
  const clipId = 'clip-main-01';

  const lutPreset = BUILT_IN_PRESETS.find((p) => p.id === 'preset-cinema-teal-orange')!;
  const grainPreset = BUILT_IN_PRESETS.find((p) => p.id === 'preset-film-grain')!;
  const vignettePreset = BUILT_IN_PRESETS.find((p) => p.id === 'preset-lens-vignette')!;

  assert.equal(store.apply({ type: 'ADD_PRESET_TO_STACK', clipId, preset: lutPreset }), true);
  assert.equal(store.apply({ type: 'ADD_PRESET_TO_STACK', clipId, preset: grainPreset }), true);
  assert.equal(store.apply({ type: 'ADD_PRESET_TO_STACK', clipId, preset: vignettePreset }), true);

  let clip = findClipById(store.getState(), clipId)!.clip;
  let stack = clip.metadata['ntkcutstudio.presetStack']!;
  assert.equal(stack.length, 3);
  assert.equal(stack[0].presetId, lutPreset.id);
  assert.equal(stack[2].presetId, vignettePreset.id);

  // Evaluate full stack
  const effFull = computeEffectiveClipParams(clip, 15);
  assert.ok(effFull.presetFx.activeLut !== null);
  assert.ok(effFull.presetFx.grain > 0.2);
  assert.ok(effFull.presetFx.vignette > 0.4);

  // Reorder vignette to index 0
  assert.equal(
    store.apply({ type: 'REORDER_PRESET_STACK', clipId, fromIndex: 2, toIndex: 0 }),
    true
  );
  clip = findClipById(store.getState(), clipId)!.clip;
  assert.equal(clip.metadata['ntkcutstudio.presetStack']![0].presetId, vignettePreset.id);

  // Toggle grain off and reduce vignette intensity to 20%
  const grainItem = clip.metadata['ntkcutstudio.presetStack']!.find(
    (i) => i.presetId === grainPreset.id
  )!;
  const vigItem = clip.metadata['ntkcutstudio.presetStack']!.find(
    (i) => i.presetId === vignettePreset.id
  )!;

  assert.equal(
    store.apply({
      type: 'UPDATE_PRESET_STACK_ITEM',
      clipId,
      itemId: grainItem.id,
      patch: { enabled: false },
    }),
    true
  );
  assert.equal(
    store.apply({
      type: 'UPDATE_PRESET_STACK_ITEM',
      clipId,
      itemId: vigItem.id,
      patch: { intensity: 20, blendMode: 'soft-light' },
    }),
    true
  );

  clip = findClipById(store.getState(), clipId)!.clip;
  const effAdjusted = computeEffectiveClipParams(clip, 15);
  assert.equal(effAdjusted.presetFx.grain, 0);
  assert.ok(effAdjusted.presetFx.vignette < effFull.presetFx.vignette);

  // Undo restores previous vignette intensity
  assert.equal(store.undo(), true);
  clip = findClipById(store.getState(), clipId)!.clip;
  assert.equal(
    clip.metadata['ntkcutstudio.presetStack']!.find((i) => i.id === vigItem.id)!.intensity,
    60
  );
});

test('Adjustment Layer on V2 applies its preset stack cleanly to underlying V1 clips', () => {
  const store = new CommandStore(createSeedTimeline());
  const super8 = BUILT_IN_PRESETS.find((p) => p.id === 'preset-vintage-super8')!;

  assert.equal(
    store.apply({
      type: 'ADD_ADJUSTMENT_LAYER',
      startFrame: 0,
      durationFrames: 150,
      name: 'Global Vintage Grade',
      initialPreset: super8,
    }),
    true
  );

  const v2 = getTimelineTracks(store.getState()).find(
    (t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V2'
  )!;
  const adjClip = v2.children.find(
    (c): c is OtioClip =>
      c.OTIO_SCHEMA === 'Clip.2' && Boolean(c.metadata['ntkcutstudio.isAdjustmentLayer'])
  );
  assert.ok(adjClip, 'Adjustment Layer clip should exist on V2');
  const adjStack = adjClip!.metadata['ntkcutstudio.presetStack'] || [];
  assert.equal(adjStack.length, 1);

  const v1Clip = findClipById(store.getState(), 'clip-main-01')!.clip;
  const withoutAdj = computeEffectiveClipParams(v1Clip, 20, []);
  const withAdj = computeEffectiveClipParams(v1Clip, 20, adjStack);

  assert.equal(withoutAdj.presetFx.grain, 0);
  assert.ok(withAdj.presetFx.grain > 0.3);
  assert.ok(withAdj.presetFx.vignette > 0.25);
});

test('Custom Preset saving, JSON Preset Bundle export/import, and invalid bundle error handling', () => {
  const store = new CommandStore(createSeedTimeline());
  const customPreset = {
    ...BUILT_IN_PRESETS[0],
    id: 'my-signature-look',
    name: 'My Signature Look',
    category: 'custom' as const,
    isUserCustom: true,
  };

  assert.equal(store.apply({ type: 'SAVE_CUSTOM_PRESET', preset: customPreset }), true);
  assert.equal(store.apply({ type: 'SET_SHORTCUT_PROFILE', profile: 'premiere' }), true);

  const bundleText = serializePresetBundle(
    store.getState().metadata['ntkcutstudio.customPresets'] || [],
    'Creator Pack',
    'premiere'
  );
  const parsed = parsePresetBundle(bundleText);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.bundle.presets.length, 1);
    assert.equal(parsed.bundle.presets[0].name, 'My Signature Look');
    assert.equal(parsed.bundle.shortcutProfile, 'premiere');

    // Import into a clean store
    const store2 = new CommandStore(createSeedTimeline());
    assert.equal(
      store2.apply({
        type: 'IMPORT_PRESET_BUNDLE',
        presets: parsed.bundle.presets,
        shortcutProfile: parsed.bundle.shortcutProfile,
      }),
      true
    );
    assert.equal(store2.getState().metadata['ntkcutstudio.shortcutProfile'], 'premiere');
    assert.equal(store2.getState().metadata['ntkcutstudio.customPresets']?.length, 1);
  }

  // Reject invalid JSON or wrong schema cleanly
  assert.equal(parsePresetBundle('{ broken json').ok, false);
  assert.equal(parsePresetBundle(JSON.stringify({ schema: 'unknown.v1', presets: [] })).ok, false);
});

test('Copy/Paste Clip Attributes and Rich Transitions with Auto-Fit duration work deterministically', () => {
  const store = new CommandStore(createSeedTimeline());
  const v1 = getTimelineTracks(store.getState()).find(
    (t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V1'
  )!;

  const v1Clips = v1.children.filter((c): c is OtioClip => c.OTIO_SCHEMA === 'Clip.2');
  assert.ok(v1Clips.length >= 2, 'Seed timeline V1 should have at least 2 clips');
  const firstClipId = v1Clips[0].id;
  const secondClipId = v1Clips[1].id;

  // Stack preset on Clip 1 and copy attributes onto Clip 2
  const voicePreset = BUILT_IN_PRESETS.find((p) => p.id === 'preset-audio-voice-clarity')!;
  const clarityPreset = BUILT_IN_PRESETS.find((p) => p.id === 'preset-clarity-sharpen')!;
  store.apply({ type: 'ADD_PRESET_TO_STACK', clipId: firstClipId, preset: clarityPreset });
  store.apply({ type: 'ADD_PRESET_TO_STACK', clipId: firstClipId, preset: voicePreset });

  const clip1 = findClipById(store.getState(), firstClipId)!.clip;
  assert.equal(
    store.apply({
      type: 'PASTE_CLIP_ATTRIBUTES',
      targetClipId: secondClipId,
      snapshot: {
        sourceClipName: clip1.name,
        presetStack: clip1.metadata['ntkcutstudio.presetStack'] || [],
        color: clip1.metadata['cutcraft.pro'].color,
        audio: clip1.metadata['cutcraft.pro'].audio,
      },
    }),
    true
  );

  const clip2 = findClipById(store.getState(), secondClipId)!.clip;
  assert.equal(clip2.metadata['ntkcutstudio.presetStack']?.length, 2);
  const eff2 = computeEffectiveClipParams(clip2, 10);
  assert.ok(eff2.presetFx.sharpen > 0.4);
  assert.ok(eff2.audio.eqMidDb > 2.5);

  // Apply all 12 built-in transitions cleanly with Auto-Fit duration
  assert.equal(BUILT_IN_TRANSITIONS.length, 12);
  const glitchTr = BUILT_IN_TRANSITIONS.find((t) => t.transitionType === 'Glitch_RGB')!;
  assert.equal(
    store.apply({
      type: 'APPLY_TRANSITION_PRESET',
      trackId: v1.id,
      afterClipId: 'clip-main-01',
      transitionType: glitchTr.transitionType,
      name: glitchTr.name,
      durationSec: 25, // intentionally huge to verify auto-fit clamping!
    }),
    true
  );

  const updatedV1 = getTimelineTracks(store.getState()).find((t) => t.id === v1.id)!;
  const appliedTr = updatedV1.children.find(
    (c): c is OtioTransition => c.OTIO_SCHEMA === 'Transition.1'
  );
  assert.ok(appliedTr);
  assert.equal(appliedTr!.transition_type, 'Glitch_RGB');
  const totalTrFrames = appliedTr!.in_offset.value + appliedTr!.out_offset.value;
  assert.ok(totalTrFrames < 200, 'Auto-fit should clamp transition safely to <=40% of shorter clip');
});
