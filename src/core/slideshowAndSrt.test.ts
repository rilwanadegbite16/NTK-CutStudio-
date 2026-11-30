import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandStore } from './commandStore';
import {
  OtioClip,
  deserializeOTIO,
  findClipById,
  getTimelineTracks,
  serializeOTIO,
} from './otioSchema';
import { createSeedTimeline } from './seedProject';
import {
  SlideshowConfig,
  computeSlideDurationsFrames,
  createDefaultSlideshowConfig,
} from './slideshow';
import { parseSRT, serializeSRT } from './srt';

test('Slideshow generation creates real OTIO clips, transitions, opening title, and auto-fade music with Undo/Redo', () => {
  const seed = createSeedTimeline();
  const store = new CommandStore(seed);
  const fps = seed.metadata['cutcraft.settings'].fps;
  const mediaBin = seed.metadata['cutcraft.mediaBin'];

  const config = createDefaultSlideshowConfig(mediaBin, '9:16');
  config.themeId = 'travel-story';
  config.slideDurationSec = 3.0;
  config.framingMode = 'blur-fill';
  config.includeTitleCards = true;
  config.titleText = 'Summer Coast Trip';
  config.autoFadeOutMusic = true;

  const applied = store.apply({ type: 'APPLY_SLIDESHOW', config });
  assert.equal(applied, true);

  const state = store.getState();
  assert.equal(state.metadata['cutcraft.settings'].aspectRatio, '9:16');
  assert.equal(state.metadata['cutcraft.settings'].width, 1080);
  assert.equal(state.metadata['cutcraft.settings'].height, 1920);

  const v1 = getTimelineTracks(state).find((t) => t.id === 'track-v1')!;
  const v1Clips = v1.children.filter((c): c is OtioClip => c.OTIO_SCHEMA === 'Clip.2');
  const v1Transitions = v1.children.filter((c) => c.OTIO_SCHEMA === 'Transition.1');

  assert.equal(v1Clips.length, config.slides.length);
  assert.equal(v1Transitions.length, config.slides.length - 1);
  // Every slide should be exact 3.0s = 90 frames at 30fps and have Ken Burns scale keyframes
  assert.equal(v1Clips[0].source_range.duration.value, 3 * fps);
  assert.ok((v1Clips[0].metadata['cutcraft.pro'].keyframes.scaleX || []).length === 2);
  assert.equal(v1Clips[0].metadata['ntkcutstudio.slideshow']?.framingMode, 'blur-fill');

  // Opening title on V2
  const v2 = getTimelineTracks(state).find((t) => t.id === 'track-v2')!;
  assert.ok(v2.children.some((c) => c.OTIO_SCHEMA === 'Clip.2' && c.name === 'Summer Coast Trip'));

  // Auto-fade-out music clip on A1 with volume keyframes ramping down to 0
  const a1 = getTimelineTracks(state).find((t) => t.id === 'track-a1')!;
  const musicClip = a1.children.find((c): c is OtioClip => c.OTIO_SCHEMA === 'Clip.2')!;
  const volKfs = musicClip.metadata['cutcraft.pro'].keyframes.volume || [];
  assert.equal(volKfs.length, 2);
  assert.equal(volKfs[1].value, 0);

  // Undo restores original seed timeline cleanly
  assert.equal(store.undo(), true);
  assert.equal(store.getState().metadata['cutcraft.settings'].aspectRatio, '16:9');
  assert.equal(store.redo(), true);
  assert.equal(store.getState().metadata['cutcraft.settings'].aspectRatio, '9:16');
});

test('Fit Slides to Music and Beat-Interval pacing produce exact drift-free RationalTime frames', () => {
  const seed = createSeedTimeline();
  const cfg = createDefaultSlideshowConfig(seed.metadata['cutcraft.mediaBin']);
  // 4 slides fitted to 301 frames of music -> sum MUST equal 301 frames exactly (zero drift!)
  cfg.fitSlidesToMusic = true;
  const fitted = computeSlideDurationsFrames(cfg.slides, cfg, 301, 30);
  assert.equal(fitted.length, 4);
  assert.equal(
    fitted.reduce((a, b) => a + b, 0),
    301
  );

  // Beat pacing at 2.0s beats with 3.4s slider snaps to 2 beats = 4.0s = 120 frames at 30fps
  cfg.fitSlidesToMusic = false;
  cfg.useBeatPacing = true;
  cfg.beatIntervalSec = 2.0;
  cfg.slideDurationSec = 3.4;
  const beatDurs = computeSlideDurationsFrames(cfg.slides, cfg, null, 30);
  assert.deepEqual(beatDurs, [120, 120, 120, 120]);
});

test('Slideshow <-> Pro Mode zero-data-loss preservation and explicit Reset Slide to Theme', () => {
  const seed = createSeedTimeline();
  const store = new CommandStore(seed);
  const cfg: SlideshowConfig = createDefaultSlideshowConfig(seed.metadata['cutcraft.mediaBin']);
  cfg.themeId = 'clean-minimal';

  store.apply({ type: 'APPLY_SLIDESHOW', config: cfg });
  const targetClipId = cfg.slides[0].clipId;

  // User switches to Pro Mode and customizes slide 1's exposure, rotation, and EQ
  store.apply({
    type: 'UPDATE_PRO_CLIP',
    clipId: targetClipId,
    transform: { rotation: 12 },
    color: { exposure: 0.7 },
    audio: { eqHighDb: 5.0 },
  });

  // User returns to Slideshow Creator and switches theme + clicks "Surprise Me" re-roll
  const nextCfg: SlideshowConfig = { ...cfg, themeId: 'upbeat-social', seed: cfg.seed + 1 };
  store.apply({ type: 'APPLY_SLIDESHOW', config: nextCfg });

  // Slide 1 MUST keep its Pro Mode edits intact while Slide 2 adopts the new theme!
  const slide1 = findClipById(store.getState(), targetClipId)!.clip;
  const slide2 = findClipById(store.getState(), cfg.slides[1].clipId)!.clip;
  assert.equal(slide1.metadata['cutcraft.pro'].hasProEdits, true);
  assert.equal(slide1.metadata['cutcraft.pro'].transform.rotation, 12);
  assert.equal(slide1.metadata['cutcraft.pro'].color.exposure, 0.7);
  assert.equal(slide1.metadata['cutcraft.pro'].audio.eqHighDb, 5.0);
  assert.equal(slide2.metadata['cutcraft.simple'].stylePreset, 'vivid');

  // Explicit "Reset Slide to Theme" resets slide 1 to Upbeat Social theme
  store.apply({ type: 'RESET_SLIDE_TO_THEME', clipId: targetClipId });
  const resetSlide1 = findClipById(store.getState(), targetClipId)!.clip;
  assert.equal(resetSlide1.metadata['cutcraft.pro'].hasProEdits, false);
  assert.equal(resetSlide1.metadata['cutcraft.pro'].transform.rotation, 0);
  assert.equal(resetSlide1.metadata['cutcraft.simple'].stylePreset, 'vivid');

  // Undo restores Pro edits on slide 1!
  store.undo();
  assert.equal(findClipById(store.getState(), targetClipId)!.clip.metadata['cutcraft.pro'].transform.rotation, 12);
});

test('Multi-Photo Collage grid metadata persists cleanly across OTIO JSON round-trip', () => {
  const seed = createSeedTimeline();
  const store = new CommandStore(seed);
  const cfg = createDefaultSlideshowConfig(seed.metadata['cutcraft.mediaBin']);
  cfg.slides[0] = {
    ...cfg.slides[0],
    collageLayout: 'grid-3up',
    collageMedia: [cfg.slides[1].media, cfg.slides[2].media],
  };

  store.apply({ type: 'APPLY_SLIDESHOW', config: cfg });
  const roundTripped = deserializeOTIO(serializeOTIO(store.getState()));
  const collageClip = findClipById(roundTripped, cfg.slides[0].clipId)!.clip;

  assert.equal(collageClip.metadata['ntkcutstudio.slideshow']?.collageLayout, 'grid-3up');
  assert.equal(collageClip.metadata['ntkcutstudio.slideshow']?.collageMedia?.length, 2);
});

test('SRT subtitle serialization, parsing, and IMPORT_SRT_CAPTIONS round-trip cleanly', () => {
  const seed = createSeedTimeline();
  const store = new CommandStore(seed);
  const fps = 30;
  const srtSample = [
    '1',
    '00:00:01,000 --> 00:00:03,500',
    'Welcome to NTK CutStudio',
    '',
    '2',
    '00:00:04,000 --> 00:00:07,000',
    'Dual-mode video editing made effortless',
  ].join('\n');

  const parsed = parseSRT(srtSample, fps);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].start.value, 30);
  assert.equal(parsed[0].end.value, 105);
  assert.equal(parsed[1].text, 'Dual-mode video editing made effortless');

  store.apply({ type: 'IMPORT_SRT_CAPTIONS', segments: parsed });
  const exportedSrt = serializeSRT(store.getState().metadata['cutcraft.transcript']);
  assert.ok(exportedSrt.includes('00:00:01,000 --> 00:00:03,500'));
  assert.ok(exportedSrt.includes('Welcome to NTK CutStudio'));

  const v2 = getTimelineTracks(store.getState()).find((t) => t.id === 'track-v2')!;
  assert.ok(v2.children.some((c) => c.OTIO_SCHEMA === 'Clip.2' && c.name === 'Welcome to NTK CutStudio'));
});
