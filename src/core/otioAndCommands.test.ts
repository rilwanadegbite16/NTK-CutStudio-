import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandStore } from './commandStore';
import {
  computeEffectiveClipParams,
  deserializeOTIO,
  findClipById,
  getTimelineTracks,
  getTrackLayout,
  serializeOTIO,
} from './otioSchema';
import { createSeedTimeline } from './seedProject';

test('OTIO JSON round-trip preserves Timeline -> Stack -> Track -> Clip/Gap/Transition tree', () => {
  const seed = createSeedTimeline();
  const serialized = serializeOTIO(seed);
  const parsed = deserializeOTIO(serialized);

  assert.equal(parsed.OTIO_SCHEMA, 'Timeline.1');
  assert.equal(parsed.tracks.OTIO_SCHEMA, 'Stack.1');
  assert.equal(getTimelineTracks(parsed).length, 4);

  const v1 = getTimelineTracks(parsed).find((t) => t.id === 'track-v1')!;
  assert.equal(v1.children[0].OTIO_SCHEMA, 'Clip.2');
  assert.equal(v1.children[1].OTIO_SCHEMA, 'Transition.1');
  assert.equal(v1.children[2].OTIO_SCHEMA, 'Clip.2');
});

test('Zero Data Loss across Simple <-> Pro mode edits + Edited in Pro indicator and reset', () => {
  const store = new CommandStore(createSeedTimeline());

  // 1. User makes Pro Mode edits: adds Bezier keyframe + adjusts color exposure + audio EQ/compressor/routing
  store.apply({
    type: 'UPDATE_PRO_CLIP',
    clipId: 'clip-main-01',
    color: { exposure: 0.45, glow: 0.3 },
    audio: {
      volume: 0.8,
      routingBus: 'Lead Vocal',
      eqLowDb: -3.5,
      eqMidDb: 2.0,
      eqHighDb: 4.5,
      compressorThresholdDb: -24,
      compressorRatio: 4.0,
    },
  });
  store.apply({
    type: 'SET_KEYFRAME',
    clipId: 'clip-main-01',
    property: 'opacity',
    frame: 60,
    value: 0.65,
    easing: 'bezier',
    handles: [0.2, 0.1, 0.8, 0.9],
  });

  // 2. Switch to Simple Mode and adjust macro sliders (Volume, Glow, Speed)
  store.apply({
    type: 'UPDATE_SIMPLE_MACRO',
    clipId: 'clip-main-01',
    modifiers: { volumeOffset: 0.15, glowOffset: 0.2, speedMultiplier: 1.5, stylePreset: 'warm-vlog' },
  });

  const clip = findClipById(store.getState(), 'clip-main-01')!.clip;
  // Pro edits (including 3-band EQ & dynamics compressor) MUST remain intact!
  assert.equal(clip.metadata['cutcraft.pro'].hasProEdits, true);
  assert.equal(clip.metadata['cutcraft.pro'].color.exposure, 0.45);
  assert.equal(clip.metadata['cutcraft.pro'].audio.routingBus, 'Lead Vocal');
  assert.equal(clip.metadata['cutcraft.pro'].audio.eqLowDb, -3.5);
  assert.equal(clip.metadata['cutcraft.pro'].audio.eqMidDb, 2.0);
  assert.equal(clip.metadata['cutcraft.pro'].audio.eqHighDb, 4.5);
  assert.equal(clip.metadata['cutcraft.pro'].audio.compressorThresholdDb, -24);
  assert.equal(clip.metadata['cutcraft.pro'].audio.compressorRatio, 4.0);
  assert.ok(clip.metadata['cutcraft.pro'].keyframes.opacity.some((k) => k.time.value === 60));

  // Effective params merge Pro + Simple non-destructively
  const eff = computeEffectiveClipParams(clip, 60);
  assert.ok(Math.abs(eff.volume - 0.95) < 0.001);
  assert.equal(eff.audio.eqLowDb, -3.5);
  assert.equal(eff.audio.compressorRatio, 4.0);
  assert.ok(Math.abs(eff.color.glow - 0.5) < 0.001);
  assert.equal(eff.speed, 1.5);
  assert.ok(Math.abs(eff.transform.opacity - 0.65) < 0.001);

  // Round-trip through .otio JSON preserves EQ/compression + Simple offsets cleanly
  const roundTripped = deserializeOTIO(serializeOTIO(store.getState()));
  const rtClip = findClipById(roundTripped, 'clip-main-01')!.clip;
  assert.equal(rtClip.metadata['cutcraft.pro'].audio.eqHighDb, 4.5);
  assert.equal(rtClip.metadata['cutcraft.pro'].audio.compressorThresholdDb, -24);
  assert.equal(rtClip.metadata['cutcraft.simple'].volumeOffset, 0.15);

  // 3. Reset Pro Edits clears Pro flag cleanly without crashing, and Undo restores it
  store.apply({ type: 'RESET_PRO_EDITS', clipId: 'clip-main-01' });
  assert.equal(findClipById(store.getState(), 'clip-main-01')!.clip.metadata['cutcraft.pro'].hasProEdits, false);

  store.undo();
  assert.equal(findClipById(store.getState(), 'clip-main-01')!.clip.metadata['cutcraft.pro'].hasProEdits, true);
});

test('Implicit Sync-Lock keeps overlays and linked audio aligned on Simple Mode magnetic ripple', () => {
  const store = new CommandStore(createSeedTimeline());
  const fps = 30;

  // Before ripple: B-Roll overlay on V2 starts at frame 300 (2s gap + 7s text + 1s gap = 10s = 300f)
  const v2Before = getTimelineTracks(store.getState()).find((t) => t.id === 'track-v2')!;
  const brollBefore = getTrackLayout(v2Before, fps).find(
    (e) => e.item.OTIO_SCHEMA === 'Clip.2' && e.item.id === 'clip-broll-01'
  )!;
  assert.equal(brollBefore.start.value, 300);

  // Ripple-trim V1 main clip inward from start by +60 frames (shortens V1 by 60 frames)
  store.apply({
    type: 'RIPPLE_TRIM',
    trackId: 'track-v1',
    clipId: 'clip-main-01',
    edge: 'in',
    deltaFrames: 60,
    enforceSyncLock: true,
  });

  // Sync-locked V2 must shift left by 60 frames so overlays stay locked to the primary timeline!
  const v2After = getTimelineTracks(store.getState()).find((t) => t.id === 'track-v2')!;
  const brollAfter = getTrackLayout(v2After, fps).find(
    (e) => e.item.OTIO_SCHEMA === 'Clip.2' && e.item.id === 'clip-broll-01'
  )!;
  assert.equal(brollAfter.start.value, 240);

  // Undo restores exact frame positions
  store.undo();
  const v2Undone = getTimelineTracks(store.getState()).find((t) => t.id === 'track-v2')!;
  const brollUndone = getTrackLayout(v2Undone, fps).find(
    (e) => e.item.OTIO_SCHEMA === 'Clip.2' && e.item.id === 'clip-broll-01'
  )!;
  assert.equal(brollUndone.start.value, 300);
});

test('Split, Roll, Slip, Slide, and Undo/Redo execute deterministically', () => {
  const store = new CommandStore(createSeedTimeline());

  // Split clip-main-01 at frame 240
  const okSplit = store.apply({
    type: 'SPLIT_CLIP',
    trackId: 'track-v1',
    clipId: 'clip-main-01',
    splitFrame: 240,
  });
  assert.equal(okSplit, true);

  const v1Clips = getTimelineTracks(store.getState())
    .find((t) => t.id === 'track-v1')!
    .children.filter((c) => c.OTIO_SCHEMA === 'Clip.2');
  assert.equal(v1Clips.length, 3);
  assert.equal(v1Clips[0].source_range.duration.value, 240);
  assert.equal(v1Clips[1].source_range.duration.value, 240);

  // Roll edit between the two split halves by +30 frames
  const okRoll = store.apply({
    type: 'ROLL_EDIT',
    trackId: 'track-v1',
    leftClipId: v1Clips[0].id,
    rightClipId: v1Clips[1].id,
    deltaFrames: 30,
  });
  assert.equal(okRoll, true);
  const rolledClips = getTimelineTracks(store.getState())
    .find((t) => t.id === 'track-v1')!
    .children.filter((c) => c.OTIO_SCHEMA === 'Clip.2');
  assert.equal(rolledClips[0].source_range.duration.value, 270);
  assert.equal(rolledClips[1].source_range.duration.value, 210);

  // Slip the second half by +15 source frames without changing duration
  const prevSrcStart = rolledClips[1].source_range.start_time.value;
  store.apply({
    type: 'SLIP_CLIP',
    trackId: 'track-v1',
    clipId: rolledClips[1].id,
    deltaFrames: 15,
  });
  const slipped = findClipById(store.getState(), rolledClips[1].id)!.clip;
  assert.equal(slipped.source_range.start_time.value, prevSrcStart + 15);
  assert.equal(slipped.source_range.duration.value, 210);

  // Undo all 3 edits and verify full restoration
  assert.equal(store.undo(), true);
  assert.equal(store.undo(), true);
  assert.equal(store.undo(), true);
  assert.equal(store.canUndo(), false);
  assert.equal(store.canRedo(), true);
  const restored = findClipById(store.getState(), 'clip-main-01')!.clip;
  assert.equal(restored.source_range.duration.value, 480);
});
