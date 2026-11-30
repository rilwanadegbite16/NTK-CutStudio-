/**
 * Deterministic Command Store (`apply` / `undo` / `redo`) operating over
 * the single canonical OTIO Timeline state.
 *
 * Key invariants guaranteed by every command:
 * 1. Exact integer RationalTime arithmetic (zero float drift).
 * 2. Zero data loss across Simple <-> Pro mode switches:
 *    - Simple Mode macros write strictly to `cutcraft.simple` modifiers.
 *    - Pro Mode edits write to `cutcraft.pro` and set `hasProEdits = true`.
 * 3. Implicit Sync-Lock protection:
 *    - Magnetic / Auto-Ripple edits on a primary track shift sync-locked
 *      overlays, captions, and linked audio tracks by the exact same frame delta.
 */

import {
  AspectRatioPreset,
  ClipAudioSettings,
  ClipColorGrade,
  ClipTransform,
  EasingMode,
  Keyframe,
  MediaReference,
  OtioClip,
  OtioEffect,
  OtioMarker,
  OtioTimeline,
  OtioTrack,
  OtioTransition,
  PreviewResolution,
  SimpleClipModifiers,
  TrackHeaderState,
  TrackKind,
  TranscriptSegment,
  cloneTimeline,
  createGap,
  defaultProMetadata,
  defaultSimpleModifiers,
  findClipById,
  getTimelineTracks,
  getTrackLayout,
} from './otioSchema';
import {
  RationalTime,
  TimeRange,
  addTime,
  clampRange,
  rationalTime,
  timeRange,
  trimRange,
  zeroTime,
} from './rationalTime';

export type EditCommand =
  | { type: 'SPLIT_CLIP'; trackId: string; clipId: string; splitFrame: number }
  | { type: 'RAZOR_ALL'; splitFrame: number }
  | {
      type: 'TRIM_CLIP';
      trackId: string;
      clipId: string;
      edge: 'in' | 'out';
      deltaFrames: number;
    }
  | {
      type: 'RIPPLE_TRIM';
      trackId: string;
      clipId: string;
      edge: 'in' | 'out';
      deltaFrames: number;
      enforceSyncLock?: boolean;
    }
  | {
      type: 'ROLL_EDIT';
      trackId: string;
      leftClipId: string;
      rightClipId: string;
      deltaFrames: number;
    }
  | {
      type: 'SLIP_CLIP';
      trackId: string;
      clipId: string;
      deltaFrames: number;
    }
  | {
      type: 'SLIDE_CLIP';
      trackId: string;
      clipId: string;
      deltaFrames: number;
    }
  | {
      type: 'RATE_STRETCH';
      trackId: string;
      clipId: string;
      newDurationFrames: number;
    }
  | {
      type: 'ADD_CLIP';
      trackId: string;
      media: MediaReference;
      insertAtFrame?: number;
      sourceRange?: TimeRange;
      name?: string;
      role?: 'primary' | 'overlay' | 'caption' | 'linked-audio' | 'music' | 'sfx';
      textOverlayText?: string;
      linkedClipId?: string;
    }
  | {
      type: 'REMOVE_CLIP';
      trackId: string;
      clipId: string;
      ripple: boolean;
      enforceSyncLock?: boolean;
    }
  | {
      type: 'MOVE_CLIP';
      fromTrackId: string;
      toTrackId: string;
      clipId: string;
      targetStartFrame: number;
      rippleSync?: boolean;
    }
  | {
      type: 'ADD_TRANSITION';
      trackId: string;
      afterClipId: string;
      transitionType: OtioTransition['transition_type'];
      durationFrames: number;
    }
  | {
      type: 'REMOVE_TRANSITION';
      trackId: string;
      transitionId: string;
    }
  | {
      type: 'SET_KEYFRAME';
      clipId: string;
      property: string;
      frame: number;
      value: number;
      easing?: EasingMode;
      handles?: [number, number, number, number];
    }
  | {
      type: 'REMOVE_KEYFRAME';
      clipId: string;
      property: string;
      keyframeId: string;
    }
  | {
      type: 'SET_KEYFRAME_EASING';
      clipId: string;
      property: string;
      keyframeId: string;
      easing: EasingMode;
      handles?: [number, number, number, number];
    }
  | {
      type: 'UPDATE_PRO_CLIP';
      clipId: string;
      transform?: Partial<ClipTransform>;
      color?: Partial<ClipColorGrade>;
      audio?: Partial<ClipAudioSettings>;
      speed?: number;
      textOverlayText?: string;
    }
  | {
      type: 'UPDATE_SIMPLE_MACRO';
      clipId: string;
      modifiers: Partial<SimpleClipModifiers>;
    }
  | {
      type: 'RESET_PRO_EDITS';
      clipId: string;
    }
  | {
      type: 'ADD_EFFECT';
      clipId: string;
      effect: Omit<OtioEffect, 'OTIO_SCHEMA' | 'id'>;
    }
  | {
      type: 'TOGGLE_EFFECT';
      clipId: string;
      effectId: string;
    }
  | {
      type: 'REMOVE_EFFECT';
      clipId: string;
      effectId: string;
    }
  | {
      type: 'UPDATE_TRACK';
      trackId: string;
      patch: Partial<TrackHeaderState>;
    }
  | {
      type: 'ADD_TRACK';
      kind: TrackKind;
      name?: string;
    }
  | {
      type: 'ADD_MARKER';
      name: string;
      frame: number;
      color?: OtioMarker['color'];
    }
  | {
      type: 'REMOVE_MARKER';
      markerId: string;
    }
  | {
      type: 'AI_APPLY_CAPTIONS';
      segments: TranscriptSegment[];
    }
  | {
      type: 'AI_UPDATE_TRANSCRIPT_SEGMENT';
      segmentId: string;
      text: string;
    }
  | {
      type: 'AI_REMOVE_SILENCES';
      trackId: string;
      silenceRanges: Array<{ startFrame: number; endFrame: number }>;
    }
  | {
      type: 'AI_SMART_REFRAME';
      aspectRatio: AspectRatioPreset;
      offsets: Array<{ clipId: string; positionX: number; positionY: number; scaleX: number; scaleY: number }>;
    }
  | {
      type: 'ADD_MEDIA_TO_BIN';
      media: MediaReference;
    }
  | {
      type: 'UPDATE_SETTINGS';
      patch: {
        name?: string;
        aspectRatio?: AspectRatioPreset;
        previewResolution?: PreviewResolution;
        useProxies?: boolean;
        snapEnabled?: boolean;
        linkSelection?: boolean;
        masterVolume?: number;
        masterMuted?: boolean;
      };
    }
  | {
      type: 'REPLACE_TIMELINE';
      timeline: OtioTimeline;
    };

let uidCounter = 100;
function nextId(prefix: string): string {
  uidCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${uidCounter}`;
}

/** Merge adjacent gaps on a track to keep the OTIO tree minimal and canonical. */
function normalizeTrackGaps(track: OtioTrack, fps: number): void {
  const merged: OtioTrack['children'] = [];
  for (const child of track.children) {
    if (child.OTIO_SCHEMA === 'Gap.1') {
      if (child.source_range.duration.value <= 0) continue;
      const prev = merged[merged.length - 1];
      if (prev && prev.OTIO_SCHEMA === 'Gap.1') {
        prev.source_range = timeRange(
          zeroTime(fps),
          addTime(prev.source_range.duration, child.source_range.duration)
        );
        continue;
      }
    }
    merged.push(child);
  }
  // Remove trailing gaps
  while (merged.length > 0 && merged[merged.length - 1].OTIO_SCHEMA === 'Gap.1') {
    merged.pop();
  }
  track.children = merged;
}

/**
 * Shift all sync-locked tracks at or after `rippleOriginFrame` by `deltaFrames`
 * so overlays, captions, and linked audio stay strictly frame-aligned.
 */
function applySyncLockRipple(
  timeline: OtioTimeline,
  sourceTrackId: string,
  rippleOriginFrame: number,
  deltaFrames: number
): void {
  if (deltaFrames === 0) return;
  const fps = timeline.metadata['cutcraft.settings'].fps;
  const tracks = getTimelineTracks(timeline);

  for (const track of tracks) {
    if (track.id === sourceTrackId) continue;
    const header = track.metadata['cutcraft.track'];
    if (!header.syncLocked || header.locked) continue;

    const layout = getTrackLayout(track, fps);
    if (layout.length === 0) continue;

    if (deltaFrames > 0) {
      // Insert a gap before the first item starting at or after rippleOriginFrame
      let inserted = false;
      for (const entry of layout) {
        if (entry.item.OTIO_SCHEMA === 'Transition.1') continue;
        if (entry.start.value >= rippleOriginFrame) {
          track.children.splice(
            entry.index,
            0,
            createGap(nextId('sync-gap'), deltaFrames, fps)
          );
          inserted = true;
          break;
        }
      }
      if (!inserted) {
        // If an item spans across rippleOriginFrame, extend a preceding gap if present
        for (let i = layout.length - 1; i >= 0; i--) {
          const entry = layout[i];
          if (entry.item.OTIO_SCHEMA === 'Gap.1' && entry.end.value <= rippleOriginFrame) {
            entry.item.source_range = timeRange(
              zeroTime(fps),
              rationalTime(entry.item.source_range.duration.value + deltaFrames, fps)
            );
            break;
          }
        }
      }
    } else {
      // Negative ripple: shrink gaps at or before the affected region by |deltaFrames|
      let toRemove = Math.abs(deltaFrames);
      for (let i = 0; i < track.children.length && toRemove > 0; i++) {
        const entry = layout[i];
        const child = track.children[i];
        if (!entry || child.OTIO_SCHEMA !== 'Gap.1') continue;
        if (entry.end.value >= rippleOriginFrame || entry.start.value >= rippleOriginFrame) {
          const avail = child.source_range.duration.value;
          const cut = Math.min(avail, toRemove);
          child.source_range = timeRange(
            zeroTime(fps),
            rationalTime(avail - cut, fps)
          );
          toRemove -= cut;
        }
      }
      // Fallback: shrink preceding gap closest to rippleOriginFrame
      if (toRemove > 0) {
        for (let i = layout.length - 1; i >= 0 && toRemove > 0; i--) {
          const child = track.children[i];
          if (child.OTIO_SCHEMA === 'Gap.1') {
            const avail = child.source_range.duration.value;
            const cut = Math.min(avail, toRemove);
            child.source_range = timeRange(
              zeroTime(fps),
              rationalTime(avail - cut, fps)
            );
            toRemove -= cut;
          }
        }
      }
    }

    normalizeTrackGaps(track, fps);
  }
}

/** Place a clip on a track at an exact timeline frame by rebuilding gap padding deterministically. */
function insertClipAtFrame(
  track: OtioTrack,
  clip: OtioClip,
  targetStartFrame: number,
  fps: number
): void {
  const safeStart = Math.max(0, Math.round(targetStartFrame));
  const layout = getTrackLayout(track, fps);
  const clipDur = clip.source_range.duration.value;

  // Collect existing non-gap clips with their start frames
  const placed: Array<{ start: number; item: OtioClip }> = [];
  for (const entry of layout) {
    if (entry.item.OTIO_SCHEMA === 'Clip.2') {
      placed.push({ start: entry.start.value, item: entry.item });
    }
  }
  placed.push({ start: safeStart, item: clip });
  placed.sort((a, b) => a.start - b.start);

  // Rebuild canonical non-overlapping sequence (pushing overlapping downstream items cleanly)
  const rebuilt: OtioTrack['children'] = [];
  let cursor = 0;
  for (const p of placed) {
    const start = Math.max(cursor, p.start);
    if (start > cursor) {
      rebuilt.push(createGap(nextId('gap'), start - cursor, fps));
    }
    rebuilt.push(p.item);
    cursor = start + p.item.source_range.duration.value;
  }
  void clipDur;
  track.children = rebuilt;
  normalizeTrackGaps(track, fps);
}

/** Pure deterministic reducer applying an EditCommand to an OtioTimeline snapshot. */
export function executeCommand(
  current: OtioTimeline,
  cmd: EditCommand
): { next: OtioTimeline; changed: boolean; label: string } {
  const next = cloneTimeline(current);
  const fps = next.metadata['cutcraft.settings'].fps;
  const tracks = getTimelineTracks(next);

  const getTrack = (id: string) => tracks.find((t) => t.id === id);

  switch (cmd.type) {
    case 'REPLACE_TIMELINE': {
      return { next: cloneTimeline(cmd.timeline), changed: true, label: 'Load Timeline' };
    }

    case 'SPLIT_CLIP': {
      const track = getTrack(cmd.trackId);
      if (!track || track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Split Clip' };
      }
      const layout = getTrackLayout(track, fps);
      const entry = layout.find(
        (e) => e.item.OTIO_SCHEMA === 'Clip.2' && e.item.id === cmd.clipId
      );
      if (!entry || entry.item.OTIO_SCHEMA !== 'Clip.2') {
        return { next: current, changed: false, label: 'Split Clip' };
      }
      const localSplit = Math.round(cmd.splitFrame) - entry.start.value;
      const totalDur = entry.item.source_range.duration.value;
      if (localSplit <= 1 || localSplit >= totalDur - 1) {
        return { next: current, changed: false, label: 'Split Clip' };
      }

      const leftClip = entry.item;
      const rightClip: OtioClip = JSON.parse(JSON.stringify(leftClip));
      rightClip.id = nextId('clip');
      rightClip.name = `${leftClip.name} (2)`;

      const srcStart = leftClip.source_range.start_time.value;
      leftClip.source_range = timeRange(
        rationalTime(srcStart, fps),
        rationalTime(localSplit, fps)
      );
      rightClip.source_range = timeRange(
        rationalTime(srcStart + localSplit, fps),
        rationalTime(totalDur - localSplit, fps)
      );

      // Partition keyframes across split point without data loss
      for (const prop of Object.keys(leftClip.metadata['cutcraft.pro'].keyframes)) {
        const allKf = leftClip.metadata['cutcraft.pro'].keyframes[prop] || [];
        leftClip.metadata['cutcraft.pro'].keyframes[prop] = allKf.filter(
          (k) => k.time.value <= localSplit
        );
        rightClip.metadata['cutcraft.pro'].keyframes[prop] = allKf
          .filter((k) => k.time.value > localSplit)
          .map((k) => ({
            ...k,
            id: nextId('kf'),
            time: rationalTime(k.time.value - localSplit, fps),
          }));
      }

      track.children.splice(entry.index + 1, 0, rightClip);
      return { next, changed: true, label: `Split ${leftClip.name}` };
    }

    case 'RAZOR_ALL': {
      let didSplit = false;
      for (const track of tracks) {
        if (track.metadata['cutcraft.track'].locked) continue;
        const layout = getTrackLayout(track, fps);
        const hit = layout.find(
          (e) =>
            e.item.OTIO_SCHEMA === 'Clip.2' &&
            cmd.splitFrame > e.start.value + 1 &&
            cmd.splitFrame < e.end.value - 1
        );
        if (hit && hit.item.OTIO_SCHEMA === 'Clip.2') {
          const localSplit = Math.round(cmd.splitFrame) - hit.start.value;
          const totalDur = hit.item.source_range.duration.value;
          const leftClip = hit.item;
          const rightClip: OtioClip = JSON.parse(JSON.stringify(leftClip));
          rightClip.id = nextId('clip');
          rightClip.name = `${leftClip.name} (2)`;
          const srcStart = leftClip.source_range.start_time.value;
          leftClip.source_range = timeRange(
            rationalTime(srcStart, fps),
            rationalTime(localSplit, fps)
          );
          rightClip.source_range = timeRange(
            rationalTime(srcStart + localSplit, fps),
            rationalTime(totalDur - localSplit, fps)
          );
          track.children.splice(hit.index + 1, 0, rightClip);
          didSplit = true;
        }
      }
      return { next: didSplit ? next : current, changed: didSplit, label: 'Razor All Tracks' };
    }

    case 'TRIM_CLIP':
    case 'RIPPLE_TRIM': {
      const track = getTrack(cmd.trackId);
      if (!track || track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Trim Clip' };
      }
      const layout = getTrackLayout(track, fps);
      const entry = layout.find(
        (e) => e.item.OTIO_SCHEMA === 'Clip.2' && e.item.id === cmd.clipId
      );
      if (!entry || entry.item.OTIO_SCHEMA !== 'Clip.2') {
        return { next: current, changed: false, label: 'Trim Clip' };
      }

      const clip = entry.item;
      const oldDur = clip.source_range.duration.value;
      const bounds = clip.media_reference.available_range;
      const newRange =
        cmd.edge === 'in'
          ? trimRange(clip.source_range, cmd.deltaFrames, 0, bounds, 5)
          : trimRange(clip.source_range, 0, cmd.deltaFrames, bounds, 5);

      const newDur = newRange.duration.value;
      const durDelta = newDur - oldDur;
      if (durDelta === 0) return { next: current, changed: false, label: 'Trim Clip' };

      clip.source_range = newRange;

      if (cmd.type === 'TRIM_CLIP') {
        // Non-ripple trim preserves downstream timing by adjusting/inserting adjacent gap
        if (cmd.edge === 'in') {
          const startShift = -durDelta; // positive if trimmed inward
          const prev = track.children[entry.index - 1];
          if (startShift > 0) {
            if (prev && prev.OTIO_SCHEMA === 'Gap.1') {
              prev.source_range = timeRange(
                zeroTime(fps),
                rationalTime(prev.source_range.duration.value + startShift, fps)
              );
            } else {
              track.children.splice(entry.index, 0, createGap(nextId('gap'), startShift, fps));
            }
          } else if (prev && prev.OTIO_SCHEMA === 'Gap.1') {
            const shrink = Math.min(prev.source_range.duration.value, Math.abs(startShift));
            prev.source_range = timeRange(
              zeroTime(fps),
              rationalTime(prev.source_range.duration.value - shrink, fps)
            );
          }
        } else {
          // Out-edge non-ripple trim
          const nextItem = track.children[entry.index + 1];
          if (durDelta < 0) {
            const gapFill = Math.abs(durDelta);
            if (nextItem && nextItem.OTIO_SCHEMA === 'Gap.1') {
              nextItem.source_range = timeRange(
                zeroTime(fps),
                rationalTime(nextItem.source_range.duration.value + gapFill, fps)
              );
            } else if (nextItem) {
              track.children.splice(entry.index + 1, 0, createGap(nextId('gap'), gapFill, fps));
            }
          } else if (nextItem && nextItem.OTIO_SCHEMA === 'Gap.1') {
            const shrink = Math.min(nextItem.source_range.duration.value, durDelta);
            nextItem.source_range = timeRange(
              zeroTime(fps),
              rationalTime(nextItem.source_range.duration.value - shrink, fps)
            );
          }
        }
        normalizeTrackGaps(track, fps);
        return { next, changed: true, label: `Trim ${clip.name}` };
      }

      // RIPPLE_TRIM: downstream items on this track naturally shift by durDelta;
      // enforce implicit sync-lock across synced tracks so overlays & linked audio stay aligned!
      if (cmd.enforceSyncLock !== false) {
        const origin = cmd.edge === 'in' ? entry.start.value : entry.end.value;
        applySyncLockRipple(next, track.id, origin, durDelta);
      }
      normalizeTrackGaps(track, fps);
      return { next, changed: true, label: `Ripple Trim ${clip.name}` };
    }

    case 'ROLL_EDIT': {
      const track = getTrack(cmd.trackId);
      if (!track || track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Roll Edit' };
      }
      const leftIdx = track.children.findIndex(
        (c) => c.OTIO_SCHEMA === 'Clip.2' && c.id === cmd.leftClipId
      );
      const rightIdx = track.children.findIndex(
        (c) => c.OTIO_SCHEMA === 'Clip.2' && c.id === cmd.rightClipId
      );
      if (leftIdx < 0 || rightIdx < 0) {
        return { next: current, changed: false, label: 'Roll Edit' };
      }
      const left = track.children[leftIdx] as OtioClip;
      const right = track.children[rightIdx] as OtioClip;
      const delta = Math.round(cmd.deltaFrames);
      if (delta === 0) return { next: current, changed: false, label: 'Roll Edit' };

      const newLeft = trimRange(left.source_range, 0, delta, left.media_reference.available_range, 5);
      const actualDelta = newLeft.duration.value - left.source_range.duration.value;
      if (actualDelta === 0) return { next: current, changed: false, label: 'Roll Edit' };

      const newRight = trimRange(right.source_range, actualDelta, 0, right.media_reference.available_range, 5);
      const rightDelta = right.source_range.duration.value - newRight.duration.value;
      const clampedDelta = Math.sign(actualDelta) * Math.min(Math.abs(actualDelta), Math.abs(rightDelta));
      if (clampedDelta === 0) return { next: current, changed: false, label: 'Roll Edit' };

      left.source_range = trimRange(left.source_range, 0, clampedDelta, left.media_reference.available_range, 5);
      right.source_range = trimRange(right.source_range, clampedDelta, 0, right.media_reference.available_range, 5);
      return { next, changed: true, label: `Roll Edit (${clampedDelta > 0 ? '+' : ''}${clampedDelta}f)` };
    }

    case 'SLIP_CLIP': {
      const track = getTrack(cmd.trackId);
      if (!track || track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Slip Clip' };
      }
      const clip = track.children.find(
        (c): c is OtioClip => c.OTIO_SCHEMA === 'Clip.2' && c.id === cmd.clipId
      );
      if (!clip) return { next: current, changed: false, label: 'Slip Clip' };
      const delta = Math.round(cmd.deltaFrames);
      if (delta === 0) return { next: current, changed: false, label: 'Slip Clip' };

      const avail = clip.media_reference.available_range;
      const maxStart = avail.start_time.value + avail.duration.value - clip.source_range.duration.value;
      const newStart = Math.max(
        avail.start_time.value,
        Math.min(maxStart, clip.source_range.start_time.value + delta)
      );
      if (newStart === clip.source_range.start_time.value) {
        return { next: current, changed: false, label: 'Slip Clip' };
      }
      clip.source_range = timeRange(
        rationalTime(newStart, fps),
        clip.source_range.duration
      );
      return { next, changed: true, label: `Slip ${clip.name}` };
    }

    case 'SLIDE_CLIP': {
      const track = getTrack(cmd.trackId);
      if (!track || track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Slide Clip' };
      }
      const idx = track.children.findIndex(
        (c) => c.OTIO_SCHEMA === 'Clip.2' && c.id === cmd.clipId
      );
      if (idx < 0) return { next: current, changed: false, label: 'Slide Clip' };
      const delta = Math.round(cmd.deltaFrames);
      if (delta === 0) return { next: current, changed: false, label: 'Slide Clip' };

      const prev = track.children[idx - 1];
      const nextItem = track.children[idx + 1];

      if (prev && prev.OTIO_SCHEMA === 'Clip.2' && nextItem && nextItem.OTIO_SCHEMA === 'Clip.2') {
        const newPrev = trimRange(prev.source_range, 0, delta, prev.media_reference.available_range, 5);
        const applied = newPrev.duration.value - prev.source_range.duration.value;
        if (applied === 0) return { next: current, changed: false, label: 'Slide Clip' };
        const newNext = trimRange(nextItem.source_range, applied, 0, nextItem.media_reference.available_range, 5);
        const actual = nextItem.source_range.duration.value - newNext.duration.value;
        const finalDelta = Math.sign(applied) * Math.min(Math.abs(applied), Math.abs(actual));
        if (finalDelta === 0) return { next: current, changed: false, label: 'Slide Clip' };
        prev.source_range = trimRange(prev.source_range, 0, finalDelta, prev.media_reference.available_range, 5);
        nextItem.source_range = trimRange(nextItem.source_range, finalDelta, 0, nextItem.media_reference.available_range, 5);
        return { next, changed: true, label: `Slide Clip (${finalDelta > 0 ? '+' : ''}${finalDelta}f)` };
      }

      // Slide against gaps if adjacent clips don't bound both sides
      const layout = getTrackLayout(track, fps);
      const entry = layout[idx];
      if (!entry || entry.item.OTIO_SCHEMA !== 'Clip.2') {
        return { next: current, changed: false, label: 'Slide Clip' };
      }
      const clip = track.children.splice(idx, 1)[0] as OtioClip;
      insertClipAtFrame(track, clip, Math.max(0, entry.start.value + delta), fps);
      return { next, changed: true, label: `Slide ${clip.name}` };
    }

    case 'RATE_STRETCH': {
      const found = findClipById(next, cmd.clipId);
      if (!found || found.track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Rate Stretch' };
      }
      const oldDur = found.clip.source_range.duration.value;
      const clampedDur = Math.max(10, Math.round(cmd.newDurationFrames));
      if (clampedDur === oldDur) return { next: current, changed: false, label: 'Rate Stretch' };
      const ratio = oldDur / clampedDur;
      found.clip.metadata['cutcraft.pro'].speed = Math.max(
        0.25,
        Math.min(4, Number((found.clip.metadata['cutcraft.pro'].speed * ratio).toFixed(2)))
      );
      found.clip.metadata['cutcraft.pro'].hasProEdits = true;
      found.clip.source_range = timeRange(
        found.clip.source_range.start_time,
        rationalTime(clampedDur, fps)
      );
      return { next, changed: true, label: `Rate Stretch ${found.clip.name}` };
    }

    case 'ADD_CLIP': {
      const track = getTrack(cmd.trackId);
      if (!track || track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Add Clip' };
      }
      const srcRange = cmd.sourceRange
        ? clampRange(cmd.sourceRange, cmd.media.available_range)
        : timeRange(
            zeroTime(fps),
            rationalTime(Math.min(cmd.media.available_range.duration.value, fps * 8), fps)
          );

      const proMeta = defaultProMetadata(
        cmd.textOverlayText
          ? {
              textOverlay: {
                text: cmd.textOverlayText,
                fontSize: 42,
                color: '#ffffff',
                backgroundColor: 'rgba(15, 23, 42, 0.72)',
                positionY: 0.82,
                fontWeight: 700,
              },
            }
          : undefined
      );

      const newClip: OtioClip = {
        OTIO_SCHEMA: 'Clip.2',
        id: nextId('clip'),
        name: cmd.name || cmd.media.name,
        media_reference: cmd.media,
        source_range: srcRange,
        effects: [],
        markers: [],
        enabled: true,
        metadata: {
          'cutcraft.pro': proMeta,
          'cutcraft.simple': defaultSimpleModifiers(),
          'cutcraft.sync': {
            role: cmd.role || (track.kind === 'Audio' ? 'linked-audio' : 'primary'),
            linkedClipId: cmd.linkedClipId,
          },
        },
      };

      if (cmd.insertAtFrame !== undefined) {
        insertClipAtFrame(track, newClip, cmd.insertAtFrame, fps);
      } else {
        track.children.push(newClip);
      }
      return { next, changed: true, label: `Add ${newClip.name}` };
    }

    case 'REMOVE_CLIP': {
      const track = getTrack(cmd.trackId);
      if (!track || track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Remove Clip' };
      }
      const layout = getTrackLayout(track, fps);
      const entry = layout.find(
        (e) => e.item.OTIO_SCHEMA === 'Clip.2' && e.item.id === cmd.clipId
      );
      if (!entry || entry.item.OTIO_SCHEMA !== 'Clip.2') {
        return { next: current, changed: false, label: 'Remove Clip' };
      }

      const clipDur = entry.duration.value;
      const clipName = entry.item.name;
      if (cmd.ripple) {
        track.children.splice(entry.index, 1);
        if (cmd.enforceSyncLock !== false) {
          applySyncLockRipple(next, track.id, entry.end.value, -clipDur);
        }
      } else {
        track.children.splice(entry.index, 1, createGap(nextId('gap'), clipDur, fps));
      }
      normalizeTrackGaps(track, fps);
      return { next, changed: true, label: `${cmd.ripple ? 'Ripple Delete' : 'Delete'} ${clipName}` };
    }

    case 'MOVE_CLIP': {
      const fromTrack = getTrack(cmd.fromTrackId);
      const toTrack = getTrack(cmd.toTrackId);
      if (
        !fromTrack ||
        !toTrack ||
        fromTrack.metadata['cutcraft.track'].locked ||
        toTrack.metadata['cutcraft.track'].locked ||
        fromTrack.kind !== toTrack.kind
      ) {
        return { next: current, changed: false, label: 'Move Clip' };
      }
      const layout = getTrackLayout(fromTrack, fps);
      const entry = layout.find(
        (e) => e.item.OTIO_SCHEMA === 'Clip.2' && e.item.id === cmd.clipId
      );
      if (!entry || entry.item.OTIO_SCHEMA !== 'Clip.2') {
        return { next: current, changed: false, label: 'Move Clip' };
      }

      const deltaMove = Math.round(cmd.targetStartFrame) - entry.start.value;
      const [clip] = fromTrack.children.splice(entry.index, 1) as [OtioClip];
      fromTrack.children.splice(entry.index, 0, createGap(nextId('gap'), entry.duration.value, fps));
      normalizeTrackGaps(fromTrack, fps);

      insertClipAtFrame(toTrack, clip, cmd.targetStartFrame, fps);

      // If linked selection is enabled, move linked clips on other tracks by the exact same delta
      if (cmd.rippleSync && deltaMove !== 0) {
        for (const t of tracks) {
          if (t.id === toTrack.id || t.metadata['cutcraft.track'].locked) continue;
          const tLayout = getTrackLayout(t, fps);
          const linked = tLayout.find(
            (e) =>
              e.item.OTIO_SCHEMA === 'Clip.2' &&
              e.item.metadata['cutcraft.sync']?.linkedClipId === clip.id
          );
          if (linked && linked.item.OTIO_SCHEMA === 'Clip.2') {
            const [lClip] = t.children.splice(linked.index, 1) as [OtioClip];
            t.children.splice(linked.index, 0, createGap(nextId('gap'), linked.duration.value, fps));
            normalizeTrackGaps(t, fps);
            insertClipAtFrame(t, lClip, Math.max(0, linked.start.value + deltaMove), fps);
          }
        }
      }
      return { next, changed: true, label: `Move ${clip.name}` };
    }

    case 'ADD_TRANSITION': {
      const track = getTrack(cmd.trackId);
      if (!track || track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Add Transition' };
      }
      const idx = track.children.findIndex(
        (c) => c.OTIO_SCHEMA === 'Clip.2' && c.id === cmd.afterClipId
      );
      if (idx < 0) return { next: current, changed: false, label: 'Add Transition' };

      // Replace existing transition if present right after the clip
      if (track.children[idx + 1]?.OTIO_SCHEMA === 'Transition.1') {
        track.children.splice(idx + 1, 1);
      }
      const half = Math.max(2, Math.floor(cmd.durationFrames / 2));
      const transition: OtioTransition = {
        OTIO_SCHEMA: 'Transition.1',
        id: nextId('tr'),
        name: cmd.transitionType.replace(/_/g, ' '),
        transition_type: cmd.transitionType,
        in_offset: rationalTime(half, fps),
        out_offset: rationalTime(cmd.durationFrames - half, fps),
        metadata: {},
      };
      track.children.splice(idx + 1, 0, transition);
      return { next, changed: true, label: `Add ${transition.name}` };
    }

    case 'REMOVE_TRANSITION': {
      const track = getTrack(cmd.trackId);
      if (!track || track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Remove Transition' };
      }
      const idx = track.children.findIndex(
        (c) => c.OTIO_SCHEMA === 'Transition.1' && c.id === cmd.transitionId
      );
      if (idx < 0) return { next: current, changed: false, label: 'Remove Transition' };
      track.children.splice(idx, 1);
      return { next, changed: true, label: 'Remove Transition' };
    }

    case 'SET_KEYFRAME': {
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Set Keyframe' };
      const pro = found.clip.metadata['cutcraft.pro'];
      const list = pro.keyframes[cmd.property] || [];
      const clampedFrame = Math.max(
        0,
        Math.min(found.clip.source_range.duration.value, Math.round(cmd.frame))
      );
      const existing = list.find((k) => k.time.value === clampedFrame);
      if (existing) {
        existing.value = cmd.value;
        if (cmd.easing) existing.easing = cmd.easing;
        if (cmd.handles) existing.handles = cmd.handles;
      } else {
        list.push({
          id: nextId('kf'),
          time: rationalTime(clampedFrame, fps),
          value: cmd.value,
          easing: cmd.easing || 'ease-in-out',
          handles: cmd.handles || [0.42, 0, 0.58, 1],
        });
        list.sort((a, b) => a.time.value - b.time.value);
      }
      pro.keyframes[cmd.property] = list;
      pro.hasProEdits = true;
      return { next, changed: true, label: `Keyframe ${cmd.property}` };
    }

    case 'REMOVE_KEYFRAME': {
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Remove Keyframe' };
      const list = found.clip.metadata['cutcraft.pro'].keyframes[cmd.property] || [];
      found.clip.metadata['cutcraft.pro'].keyframes[cmd.property] = list.filter(
        (k) => k.id !== cmd.keyframeId
      );
      return { next, changed: true, label: `Remove ${cmd.property} Keyframe` };
    }

    case 'SET_KEYFRAME_EASING': {
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Set Keyframe Easing' };
      const list = found.clip.metadata['cutcraft.pro'].keyframes[cmd.property] || [];
      const kf = list.find((k) => k.id === cmd.keyframeId);
      if (!kf) return { next: current, changed: false, label: 'Set Keyframe Easing' };
      kf.easing = cmd.easing;
      if (cmd.handles) kf.handles = cmd.handles;
      found.clip.metadata['cutcraft.pro'].hasProEdits = true;
      return { next, changed: true, label: `Easing: ${cmd.easing}` };
    }

    case 'UPDATE_PRO_CLIP': {
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Update Pro Clip' };
      const pro = found.clip.metadata['cutcraft.pro'];
      if (cmd.transform) pro.transform = { ...pro.transform, ...cmd.transform };
      if (cmd.color) pro.color = { ...pro.color, ...cmd.color };
      if (cmd.audio) pro.audio = { ...pro.audio, ...cmd.audio };
      if (cmd.speed !== undefined) pro.speed = Math.max(0.25, Math.min(4, cmd.speed));
      if (cmd.textOverlayText !== undefined && pro.textOverlay) {
        pro.textOverlay.text = cmd.textOverlayText;
      }
      pro.hasProEdits = true;
      return { next, changed: true, label: `Pro Edit ${found.clip.name}` };
    }

    case 'UPDATE_SIMPLE_MACRO': {
      // Strictly non-destructive: writes ONLY to `cutcraft.simple`, preserving `cutcraft.pro` intact!
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Simple Macro' };
      found.clip.metadata['cutcraft.simple'] = {
        ...found.clip.metadata['cutcraft.simple'],
        ...cmd.modifiers,
      };
      return { next, changed: true, label: `Macro Adjust ${found.clip.name}` };
    }

    case 'RESET_PRO_EDITS': {
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Reset Pro Edits' };
      const preservedText = found.clip.metadata['cutcraft.pro'].textOverlay;
      found.clip.metadata['cutcraft.pro'] = defaultProMetadata(
        preservedText ? { textOverlay: preservedText } : undefined
      );
      found.clip.effects = found.clip.effects.filter((e) => e.sourceMode !== 'pro');
      return { next, changed: true, label: `Reset Pro Edits on ${found.clip.name}` };
    }

    case 'ADD_EFFECT': {
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Add Effect' };
      found.clip.effects.push({
        OTIO_SCHEMA: 'Effect.1',
        id: nextId('fx'),
        ...cmd.effect,
      });
      if (cmd.effect.sourceMode === 'pro') {
        found.clip.metadata['cutcraft.pro'].hasProEdits = true;
      }
      return { next, changed: true, label: `Add Effect ${cmd.effect.name}` };
    }

    case 'TOGGLE_EFFECT': {
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Toggle Effect' };
      const fx = found.clip.effects.find((e) => e.id === cmd.effectId);
      if (!fx) return { next: current, changed: false, label: 'Toggle Effect' };
      fx.enabled = !fx.enabled;
      return { next, changed: true, label: `${fx.enabled ? 'Enable' : 'Disable'} ${fx.name}` };
    }

    case 'REMOVE_EFFECT': {
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Remove Effect' };
      found.clip.effects = found.clip.effects.filter((e) => e.id !== cmd.effectId);
      return { next, changed: true, label: 'Remove Effect' };
    }

    case 'UPDATE_TRACK': {
      const track = getTrack(cmd.trackId);
      if (!track) return { next: current, changed: false, label: 'Update Track' };
      track.metadata['cutcraft.track'] = {
        ...track.metadata['cutcraft.track'],
        ...cmd.patch,
      };
      return { next, changed: true, label: `Update Track ${track.metadata['cutcraft.track'].code}` };
    }

    case 'ADD_TRACK': {
      const sameKind = tracks.filter((t) => t.kind === cmd.kind);
      const code = `${cmd.kind === 'Video' ? 'V' : 'A'}${sameKind.length + 1}`;
      const newTrack: OtioTrack = {
        OTIO_SCHEMA: 'Track.1',
        id: nextId(cmd.kind === 'Video' ? 'vtrack' : 'atrack'),
        name: cmd.name || `${cmd.kind} ${sameKind.length + 1}`,
        kind: cmd.kind,
        children: [],
        effects: [],
        markers: [],
        enabled: true,
        metadata: {
          'cutcraft.track': {
            code,
            locked: false,
            muted: false,
            solo: false,
            syncLocked: true,
            targetPatched: false,
            volume: 1,
            pan: 0,
          },
        },
      };
      if (cmd.kind === 'Video') {
        next.tracks.children.unshift(newTrack);
      } else {
        next.tracks.children.push(newTrack);
      }
      return { next, changed: true, label: `Add Track ${code}` };
    }

    case 'ADD_MARKER': {
      const marker: OtioMarker = {
        OTIO_SCHEMA: 'Marker.2',
        id: nextId('mk'),
        name: cmd.name,
        color: cmd.color || 'CYAN',
        marked_range: timeRange(rationalTime(Math.max(0, Math.round(cmd.frame)), fps), rationalTime(1, fps)),
        metadata: {},
      };
      next.metadata['cutcraft.markers'].push(marker);
      return { next, changed: true, label: `Add Marker "${cmd.name}"` };
    }

    case 'REMOVE_MARKER': {
      next.metadata['cutcraft.markers'] = next.metadata['cutcraft.markers'].filter(
        (m) => m.id !== cmd.markerId
      );
      return { next, changed: true, label: 'Remove Marker' };
    }

    case 'AI_APPLY_CAPTIONS': {
      next.metadata['cutcraft.transcript'] = cmd.segments;
      // Place/update caption clips on top video overlay track (V2)
      let overlayTrack = tracks.find(
        (t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V2'
      );
      if (!overlayTrack) {
        overlayTrack = tracks.find((t) => t.kind === 'Video');
      }
      if (overlayTrack && !overlayTrack.metadata['cutcraft.track'].locked) {
        // Remove previous auto-captions only (preserve other overlays)
        overlayTrack.children = overlayTrack.children.filter(
          (c) => !(c.OTIO_SCHEMA === 'Clip.2' && c.metadata['cutcraft.sync']?.role === 'caption')
        );
        normalizeTrackGaps(overlayTrack, fps);

        for (const seg of cmd.segments) {
          const dur = Math.max(10, seg.end.value - seg.start.value);
          const capMedia: MediaReference = {
            OTIO_SCHEMA: 'GeneratorReference.1',
            id: nextId('cap-ref'),
            name: seg.text.slice(0, 24),
            target_url: 'generator://caption',
            available_range: timeRange(zeroTime(fps), rationalTime(dur, fps)),
            media_kind: 'text',
            width: next.metadata['cutcraft.settings'].width,
            height: next.metadata['cutcraft.settings'].height,
            fps,
            binFolder: 'AI_Assets',
            metadata: {},
          };
          const capClip: OtioClip = {
            OTIO_SCHEMA: 'Clip.2',
            id: nextId('cap'),
            name: seg.text,
            media_reference: capMedia,
            source_range: timeRange(zeroTime(fps), rationalTime(dur, fps)),
            effects: [],
            markers: [],
            enabled: true,
            metadata: {
              'cutcraft.pro': defaultProMetadata({
                textOverlay: {
                  text: seg.text,
                  fontSize: 38,
                  color: '#ffffff',
                  backgroundColor: 'rgba(15, 17, 23, 0.78)',
                  positionY: 0.84,
                  fontWeight: 600,
                },
              }),
              'cutcraft.simple': defaultSimpleModifiers(),
              'cutcraft.sync': { role: 'caption' },
              'cutcraft.colorTag': 'amber',
            },
          };
          insertClipAtFrame(overlayTrack, capClip, seg.start.value, fps);
        }
      }
      return { next, changed: true, label: `Generate ${cmd.segments.length} AI Captions` };
    }

    case 'AI_UPDATE_TRANSCRIPT_SEGMENT': {
      const seg = next.metadata['cutcraft.transcript'].find((s) => s.id === cmd.segmentId);
      if (!seg) return { next: current, changed: false, label: 'Edit Caption' };
      const oldText = seg.text;
      seg.text = cmd.text;
      // Sync matching caption clip text on timeline
      for (const track of tracks) {
        for (const child of track.children) {
          if (
            child.OTIO_SCHEMA === 'Clip.2' &&
            child.metadata['cutcraft.sync']?.role === 'caption' &&
            (child.name === oldText || child.metadata['cutcraft.pro'].textOverlay?.text === oldText)
          ) {
            child.name = cmd.text;
            if (child.metadata['cutcraft.pro'].textOverlay) {
              child.metadata['cutcraft.pro'].textOverlay.text = cmd.text;
            }
          }
        }
      }
      return { next, changed: true, label: 'Edit Transcript Caption' };
    }

    case 'AI_REMOVE_SILENCES': {
      const track = getTrack(cmd.trackId);
      if (!track || track.metadata['cutcraft.track'].locked || cmd.silenceRanges.length === 0) {
        return { next: current, changed: false, label: 'Remove Silences' };
      }
      // Sort descending so cutting later ranges doesn't invalidate earlier frame coordinates
      const sorted = [...cmd.silenceRanges].sort((a, b) => b.startFrame - a.startFrame);
      let removedCount = 0;

      for (const sil of sorted) {
        const silDur = sil.endFrame - sil.startFrame;
        if (silDur < 4) continue;
        const layout = getTrackLayout(track, fps);
        const hit = layout.find(
          (e) =>
            e.item.OTIO_SCHEMA === 'Clip.2' &&
            sil.startFrame >= e.start.value &&
            sil.endFrame <= e.end.value
        );
        if (!hit || hit.item.OTIO_SCHEMA !== 'Clip.2') continue;

        const clip = hit.item;
        const localIn = sil.startFrame - hit.start.value;
        const localOut = sil.endFrame - hit.start.value;
        const srcStart = clip.source_range.start_time.value;
        const totalDur = clip.source_range.duration.value;

        const replacement: OtioClip[] = [];
        if (localIn >= 4) {
          const left: OtioClip = JSON.parse(JSON.stringify(clip));
          left.source_range = timeRange(rationalTime(srcStart, fps), rationalTime(localIn, fps));
          replacement.push(left);
        }
        if (totalDur - localOut >= 4) {
          const right: OtioClip = JSON.parse(JSON.stringify(clip));
          right.id = nextId('clip');
          right.name = `${clip.name} (Cut)`;
          right.source_range = timeRange(
            rationalTime(srcStart + localOut, fps),
            rationalTime(totalDur - localOut, fps)
          );
          replacement.push(right);
        }

        track.children.splice(hit.index, 1, ...replacement);
        applySyncLockRipple(next, track.id, sil.endFrame, -silDur);
        removedCount += 1;
      }

      if (removedCount === 0) {
        return { next: current, changed: false, label: 'Remove Silences' };
      }
      normalizeTrackGaps(track, fps);
      return { next, changed: true, label: `Cut ${removedCount} Silence Regions` };
    }

    case 'AI_SMART_REFRAME': {
      next.metadata['cutcraft.settings'].aspectRatio = cmd.aspectRatio;
      if (cmd.aspectRatio === '9:16') {
        next.metadata['cutcraft.settings'].width = 1080;
        next.metadata['cutcraft.settings'].height = 1920;
      } else if (cmd.aspectRatio === '1:1') {
        next.metadata['cutcraft.settings'].width = 1080;
        next.metadata['cutcraft.settings'].height = 1080;
      } else {
        next.metadata['cutcraft.settings'].width = 1920;
        next.metadata['cutcraft.settings'].height = 1080;
      }
      for (const off of cmd.offsets) {
        const found = findClipById(next, off.clipId);
        if (found) {
          found.clip.metadata['cutcraft.pro'].transform.positionX = off.positionX;
          found.clip.metadata['cutcraft.pro'].transform.positionY = off.positionY;
          found.clip.metadata['cutcraft.pro'].transform.scaleX = off.scaleX;
          found.clip.metadata['cutcraft.pro'].transform.scaleY = off.scaleY;
        }
      }
      return { next, changed: true, label: `Smart Reframe (${cmd.aspectRatio})` };
    }

    case 'ADD_MEDIA_TO_BIN': {
      next.metadata['cutcraft.mediaBin'].unshift(cmd.media);
      return { next, changed: true, label: `Import ${cmd.media.name}` };
    }

    case 'UPDATE_SETTINGS': {
      if (cmd.patch.name !== undefined) next.name = cmd.patch.name;
      const settings = next.metadata['cutcraft.settings'];
      if (cmd.patch.aspectRatio !== undefined) {
        settings.aspectRatio = cmd.patch.aspectRatio;
        if (cmd.patch.aspectRatio === '9:16') {
          settings.width = 1080;
          settings.height = 1920;
        } else if (cmd.patch.aspectRatio === '1:1') {
          settings.width = 1080;
          settings.height = 1080;
        } else {
          settings.width = 1920;
          settings.height = 1080;
        }
      }
      if (cmd.patch.previewResolution !== undefined) {
        settings.previewResolution = cmd.patch.previewResolution;
      }
      if (cmd.patch.useProxies !== undefined) settings.useProxies = cmd.patch.useProxies;
      if (cmd.patch.snapEnabled !== undefined) settings.snapEnabled = cmd.patch.snapEnabled;
      if (cmd.patch.linkSelection !== undefined) settings.linkSelection = cmd.patch.linkSelection;
      if (cmd.patch.masterVolume !== undefined) settings.masterVolume = cmd.patch.masterVolume;
      if (cmd.patch.masterMuted !== undefined) settings.masterMuted = cmd.patch.masterMuted;
      return { next, changed: true, label: 'Update Project Settings' };
    }
  }
}

export interface HistoryEntry {
  timeline: OtioTimeline;
  label: string;
  timestamp: number;
}

/**
 * Deterministic Undo/Redo Command Store.
 * Shared across Simple Mode and Pro Mode so history never forks or resets.
 */
export class CommandStore {
  private present: OtioTimeline;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private readonly maxHistory: number;
  private listeners = new Set<() => void>();

  constructor(initialTimeline: OtioTimeline, maxHistory = 100) {
    this.present = cloneTimeline(initialTimeline);
    this.maxHistory = maxHistory;
  }

  getState(): OtioTimeline {
    return this.present;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  getLastActionLabel(): string | null {
    if (this.undoStack.length === 0) return null;
    return this.undoStack[this.undoStack.length - 1].label;
  }

  getHistoryCounts(): { undoCount: number; redoCount: number } {
    return { undoCount: this.undoStack.length, redoCount: this.redoStack.length };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  apply(command: EditCommand): boolean {
    const { next, changed, label } = executeCommand(this.present, command);
    if (!changed) return false;

    this.undoStack.push({
      timeline: this.present,
      label,
      timestamp: Date.now(),
    });
    if (this.undoStack.length > this.maxHistory) {
      this.undoStack.shift();
    }
    this.present = next;
    this.redoStack = [];
    this.emit();
    return true;
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push({
      timeline: this.present,
      label: prev.label,
      timestamp: Date.now(),
    });
    this.present = prev.timeline;
    this.emit();
    return true;
  }

  redo(): boolean {
    const nextEntry = this.redoStack.pop();
    if (!nextEntry) return false;
    this.undoStack.push({
      timeline: this.present,
      label: nextEntry.label,
      timestamp: Date.now(),
    });
    this.present = nextEntry.timeline;
    this.emit();
    return true;
  }
}
