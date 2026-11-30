import test from 'node:test';
import assert from 'node:assert/strict';
import { computeFramePacing } from './framePacing';

test('computeFramePacing holds frame when audio clock has not reached next PTS', () => {
  // At 30 fps, frame 10 PTS is 0.3333s, frame 11 PTS is 0.3667s
  const decision = computeFramePacing(0.35, 10, 30, 900);
  assert.equal(decision.action, 'hold');
  assert.equal(decision.targetFrame, 10);
  assert.equal(decision.droppedFrames, 0);
});

test('computeFramePacing advances 1 frame when audio clock crosses next PTS boundary', () => {
  const decision = computeFramePacing(11 / 30, 10, 30, 900);
  assert.equal(decision.action, 'advance');
  assert.equal(decision.targetFrame, 11);
  assert.equal(decision.droppedFrames, 0);
});

test('computeFramePacing drops late intermediate frames when audio clock runs ahead', () => {
  // Audio clock jumped from frame 10 to frame 14 -> skip frames 11, 12, 13 (3 dropped)
  const decision = computeFramePacing(14 / 30 + 0.005, 10, 30, 900);
  assert.equal(decision.action, 'drop');
  assert.equal(decision.targetFrame, 14);
  assert.equal(decision.droppedFrames, 3);
  assert.ok(decision.ptsDriftMs > 100);
});

test('computeFramePacing signals ended when audio clock reaches timeline duration', () => {
  const decision = computeFramePacing(30.05, 899, 30, 900);
  assert.equal(decision.action, 'ended');
  assert.equal(decision.targetFrame, 900);
});
