import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addTime,
  clampRange,
  clampTime,
  compareTime,
  endTimeExclusive,
  equalsTime,
  fromSeconds,
  fromTimecode,
  rangeContainsTime,
  rangeIntersection,
  rangesOverlap,
  rationalTime,
  rescaledTo,
  subtractTime,
  timeRange,
  toSeconds,
  toTimecode,
  trimRange,
} from './rationalTime';

test('RationalTime zero floating-point drift across 10,000 frame increments', () => {
  let t = rationalTime(0, 30);
  const oneFrame = rationalTime(1, 30);
  for (let i = 0; i < 10_000; i++) {
    t = addTime(t, oneFrame);
  }
  assert.equal(t.value, 10_000);
  assert.equal(t.rate, 30);
  assert.equal(toTimecode(t), '00:05:33:10');
});

test('RationalTime exact cross-rate comparison and rescaling (24fps, 30fps, 60fps, 48kHz)', () => {
  const halfSec24 = rationalTime(12, 24);
  const halfSec30 = rationalTime(15, 30);
  const halfSec48k = rationalTime(24000, 48000);

  assert.equal(equalsTime(halfSec24, halfSec30), true);
  assert.equal(equalsTime(halfSec30, halfSec48k), true);
  assert.equal(compareTime(rationalTime(11, 24), halfSec30), -1);
  assert.equal(compareTime(rationalTime(16, 30), halfSec24), 1);

  const rescaled = rescaledTo(halfSec24, 60);
  assert.equal(rescaled.value, 30);
  assert.equal(rescaled.rate, 60);

  const diff = subtractTime(rationalTime(45, 30), halfSec24);
  assert.equal(diff.value, 30);
  assert.equal(diff.rate, 30);
});

test('Timecode round-trip and seconds conversion', () => {
  const t = fromTimecode('00:14:22', 30);
  assert.equal(toTimecode(t, true), '00:14:22');
  assert.equal(toTimecode(t, false), '00:00:14:22');
  assert.equal(t.value, 14 * 30 + 22);

  const fromSec = fromSeconds(2.5, 24);
  assert.equal(fromSec.value, 60);
  assert.equal(toSeconds(fromSec), 2.5);
});

test('TimeRange overlap, intersection, clamping, and exact trimming', () => {
  const bounds = timeRange(rationalTime(0, 30), rationalTime(300, 30));
  const a = timeRange(rationalTime(30, 30), rationalTime(90, 30)); // [30, 120)
  const b = timeRange(rationalTime(90, 30), rationalTime(60, 30)); // [90, 150)
  const c = timeRange(rationalTime(120, 30), rationalTime(30, 30)); // [120, 150)

  assert.equal(endTimeExclusive(a).value, 120);
  assert.equal(rangeContainsTime(a, rationalTime(30, 30)), true);
  assert.equal(rangeContainsTime(a, rationalTime(120, 30)), false);

  assert.equal(rangesOverlap(a, b), true);
  assert.equal(rangesOverlap(a, c), false);

  const inter = rangeIntersection(a, b);
  assert.ok(inter);
  assert.equal(inter.start_time.value, 90);
  assert.equal(inter.duration.value, 30);

  const clamped = clampRange(
    timeRange(rationalTime(-20, 30), rationalTime(400, 30)),
    bounds
  );
  assert.equal(clamped.start_time.value, 0);
  assert.equal(clamped.duration.value, 300);

  const trimmed = trimRange(a, 10, -20, bounds, 5);
  assert.equal(trimmed.start_time.value, 40);
  assert.equal(trimmed.duration.value, 60);

  const clampedPt = clampTime(rationalTime(500, 30), rationalTime(0, 30), rationalTime(300, 30));
  assert.equal(clampedPt.value, 300);
});
