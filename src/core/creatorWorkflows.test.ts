import assert from 'node:assert/strict';
import test from 'node:test';
import { CommandStore } from './commandStore';
import {
  OtioClip,
  OtioTransition,
  computeEffectiveClipParams,
  findClipById,
  getTimelineTracks,
} from './otioSchema';
import { BUILT_IN_PRESETS, BUILT_IN_TRANSITIONS } from './presetRegistry';
import { createBlankTimeline, createSeedTimeline } from './seedProject';
import { clampWatermarkRegion, createWatermarkRegion } from './watermarkRemoval';

test('createBlankTimeline builds an empty project with custom name, aspect ratio, fps, and optional stock bin', () => {
  const blank = createBlankTimeline({
    name: 'My Social Reel',
    aspectRatio: '9:16',
    fps: 60,
    includeStockBin: false,
  });

  assert.equal(blank.name, 'My Social Reel');
  assert.equal(blank.metadata['cutcraft.settings'].aspectRatio, '9:16');
  assert.equal(blank.metadata['cutcraft.settings'].width, 1080);
  assert.equal(blank.metadata['cutcraft.settings'].height, 1920);
  assert.equal(blank.metadata['cutcraft.settings'].fps, 60);
  assert.equal(blank.metadata['cutcraft.mediaBin'].length, 0);

  const tracks = getTimelineTracks(blank);
  assert.equal(tracks.length, 4);
  assert.ok(tracks.every((t) => t.children.length === 0));

  const withStock = createBlankTimeline({ includeStockBin: true });
  assert.ok(withStock.metadata['cutcraft.mediaBin'].length > 0);
});

test('watermark removal commands add, clamp, update, remove, clear, expose effective params, and support Undo/Redo', () => {
  const store = new CommandStore(createSeedTimeline());
  const v1 = getTimelineTracks(store.getState()).find(
    (t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V1'
  );
  assert.ok(v1);
  const clip = v1.children.find((c): c is OtioClip => c.OTIO_SCHEMA === 'Clip.2');
  assert.ok(clip);

  const region = createWatermarkRegion('bottom-right');
  assert.equal(
    store.apply({
      type: 'ADD_WATERMARK_REMOVAL',
      clipId: clip.id,
      region,
    }),
    true
  );

  let updatedClip = findClipById(store.getState(), clip.id)?.clip;
  assert.ok(updatedClip);
  assert.equal(updatedClip.metadata['cutcraft.pro'].watermarkRemovals?.length, 1);

  // Out-of-bounds patch gets clamped safely inside [0..1]
  assert.equal(
    store.apply({
      type: 'UPDATE_WATERMARK_REMOVAL',
      clipId: clip.id,
      regionId: region.id,
      patch: { x: 1.5, y: -0.4, width: 0.4, mode: 'blur', strength: 2.0 },
    }),
    true
  );

  updatedClip = findClipById(store.getState(), clip.id)?.clip;
  assert.ok(updatedClip);
  const eff = computeEffectiveClipParams(updatedClip, 0);
  assert.equal(eff.watermarkRemovals.length, 1);
  assert.equal(eff.watermarkRemovals[0].mode, 'blur');
  assert.ok(eff.watermarkRemovals[0].x + eff.watermarkRemovals[0].width <= 1.0001);
  assert.ok(eff.watermarkRemovals[0].y >= 0);
  assert.equal(eff.watermarkRemovals[0].strength, 1);

  // Disabled regions are preserved in metadata but filtered out of active effective params
  assert.equal(
    store.apply({
      type: 'UPDATE_WATERMARK_REMOVAL',
      clipId: clip.id,
      regionId: region.id,
      patch: { enabled: false },
    }),
    true
  );
  updatedClip = findClipById(store.getState(), clip.id)?.clip;
  assert.ok(updatedClip);
  assert.equal(computeEffectiveClipParams(updatedClip, 0).watermarkRemovals.length, 0);

  // Remove and Undo/Redo
  assert.equal(
    store.apply({
      type: 'REMOVE_WATERMARK_REMOVAL',
      clipId: clip.id,
      regionId: region.id,
    }),
    true
  );
  assert.equal(
    findClipById(store.getState(), clip.id)?.clip.metadata['cutcraft.pro'].watermarkRemovals?.length,
    0
  );

  store.undo();
  assert.equal(
    findClipById(store.getState(), clip.id)?.clip.metadata['cutcraft.pro'].watermarkRemovals?.length,
    1
  );

  assert.equal(store.apply({ type: 'CLEAR_WATERMARK_REMOVALS', clipId: clip.id }), true);
  assert.equal(
    findClipById(store.getState(), clip.id)?.clip.metadata['cutcraft.pro'].watermarkRemovals?.length,
    0
  );

  // Direct clamp helper bounds check
  const clamped = clampWatermarkRegion({ ...region, width: 0.001, height: 5, feather: -10 });
  assert.ok(clamped.width >= 0.03);
  assert.ok(clamped.height <= 0.85);
  assert.equal(clamped.feather, 0);
});

test('UPDATE_TEXT_OVERLAY edits title style and Text presets auto-style or create a V2 overlay when a video clip is selected', () => {
  const store = new CommandStore(createSeedTimeline());
  const tracks = getTimelineTracks(store.getState());
  const v1 = tracks.find((t) => t.metadata['cutcraft.track'].code === 'V1');
  const v2 = tracks.find((t) => t.metadata['cutcraft.track'].code === 'V2');
  assert.ok(v1 && v2);

  const v1Clip = v1.children.find((c): c is OtioClip => c.OTIO_SCHEMA === 'Clip.2');
  assert.ok(v1Clip);

  const textPreset = BUILT_IN_PRESETS.find((p) => p.category === 'text');
  assert.ok(textPreset);

  // Apply a Text preset while a V1 video clip is selected
  const applied = store.apply({
    type: 'ADD_PRESET_TO_STACK',
    clipId: v1Clip.id,
    preset: textPreset,
    playheadFrame: 45,
  });
  assert.equal(applied, true);

  const v2After = getTimelineTracks(store.getState()).find(
    (t) => t.metadata['cutcraft.track'].code === 'V2'
  );
  assert.ok(v2After);
  const textClip = v2After.children.find(
    (c): c is OtioClip =>
      c.OTIO_SCHEMA === 'Clip.2' && Boolean(c.metadata['cutcraft.pro'].textOverlay)
  );
  assert.ok(textClip);
  assert.ok(
    (textClip.metadata['ntkcutstudio.presetStack'] || []).some((p) => p.presetId === textPreset.id)
  );

  // Edit text copy and typography via UPDATE_TEXT_OVERLAY
  assert.equal(
    store.apply({
      type: 'UPDATE_TEXT_OVERLAY',
      clipId: textClip.id,
      patch: { text: 'Summer Highlights', fontSize: 64, color: '#fde047' },
    }),
    true
  );

  const edited = findClipById(store.getState(), textClip.id)?.clip;
  assert.equal(edited?.metadata['cutcraft.pro'].textOverlay?.text, 'Summer Highlights');
  assert.equal(edited?.metadata['cutcraft.pro'].textOverlay?.fontSize, 64);
  assert.equal(edited?.metadata['cutcraft.pro'].textOverlay?.color, '#fde047');
});

test('transition duration updates and applying transitions on < 2 clips fails cleanly', () => {
  const smoothZoom = BUILT_IN_TRANSITIONS.find((t) => t.transitionType === 'Smooth_Zoom');
  assert.ok(smoothZoom);

  const blankStore = new CommandStore(createBlankTimeline());
  const blankV1 = getTimelineTracks(blankStore.getState()).find(
    (t) => t.metadata['cutcraft.track'].code === 'V1'
  );
  assert.ok(blankV1);
  assert.equal(
    blankStore.apply({
      type: 'APPLY_TRANSITION_PRESET',
      trackId: blankV1.id,
      afterClipId: 'missing-clip',
      transitionType: smoothZoom.transitionType,
      name: smoothZoom.name,
      durationSec: 0.8,
    }),
    false
  );

  const store = new CommandStore(createSeedTimeline());
  const v1 = getTimelineTracks(store.getState()).find(
    (t) => t.metadata['cutcraft.track'].code === 'V1'
  );
  assert.ok(v1);
  const firstClip = v1.children.find((c): c is OtioClip => c.OTIO_SCHEMA === 'Clip.2');
  assert.ok(firstClip);

  assert.equal(
    store.apply({
      type: 'APPLY_TRANSITION_PRESET',
      trackId: v1.id,
      afterClipId: firstClip.id,
      transitionType: smoothZoom.transitionType,
      name: smoothZoom.name,
      durationSec: 0.8,
    }),
    true
  );

  const v1After = getTimelineTracks(store.getState()).find(
    (t) => t.metadata['cutcraft.track'].code === 'V1'
  );
  const transition = v1After?.children.find(
    (item): item is OtioTransition => item.OTIO_SCHEMA === 'Transition.1'
  );
  assert.ok(transition);
  assert.equal(transition.name, smoothZoom.name);

  assert.equal(
    store.apply({
      type: 'UPDATE_TRANSITION_DURATION',
      trackId: v1.id,
      transitionId: transition.id,
      durationSec: 1.2,
    }),
    true
  );

  const v1Updated = getTimelineTracks(store.getState()).find(
    (t) => t.metadata['cutcraft.track'].code === 'V1'
  );
  const updatedTr = v1Updated?.children.find(
    (item): item is OtioTransition =>
      item.OTIO_SCHEMA === 'Transition.1' && item.id === transition.id
  );
  assert.ok(updatedTr);
  assert.equal(updatedTr.in_offset.value + updatedTr.out_offset.value, 36);
});
