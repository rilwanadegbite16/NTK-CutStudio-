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
  ClipMaskSettings,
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
  SafeZonePreset,
  SimpleClipModifiers,
  TextOverlayStyle,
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
import { WatermarkRemovalRegion, clampWatermarkRegion } from './watermarkRemoval';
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
import {
  SLIDESHOW_THEMES,
  SlideshowConfig,
  buildSlideshowClipForSlide,
  buildSlideshowTransition,
  computeSlideDurationsFrames,
} from './slideshow';
import {
  PresetBlendMode,
  PresetDefinition,
  PresetEffectParams,
  PresetStackItem,
  RichTransitionType,
  ShortcutProfileId,
  createPresetStackItemFromDef,
} from './presetRegistry';
import { SpeedRampConfig } from './speedRamp';

export interface ClipAttributeSnapshot {
  sourceClipName: string;
  presetStack: PresetStackItem[];
  color?: ClipColorGrade;
  transform?: ClipTransform;
  audio?: ClipAudioSettings;
}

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
        safeZoneOverlay?: SafeZonePreset;
      };
    }
  | {
      type: 'APPLY_SLIDESHOW';
      config: SlideshowConfig;
    }
  | {
      type: 'RESET_SLIDE_TO_THEME';
      clipId: string;
    }
  | {
      type: 'IMPORT_SRT_CAPTIONS';
      segments: TranscriptSegment[];
    }
  | {
      type: 'ADD_PRESET_TO_STACK';
      clipId: string;
      preset: PresetDefinition;
      playheadFrame?: number;
    }
  | {
      type: 'UPDATE_PRESET_STACK_ITEM';
      clipId: string;
      itemId: string;
      patch: {
        enabled?: boolean;
        intensity?: number;
        blendMode?: PresetBlendMode;
        params?: Partial<PresetEffectParams>;
      };
    }
  | {
      type: 'REORDER_PRESET_STACK';
      clipId: string;
      fromIndex: number;
      toIndex: number;
    }
  | {
      type: 'REMOVE_PRESET_FROM_STACK';
      clipId: string;
      itemId: string;
    }
  | {
      type: 'CLEAR_PRESET_STACK';
      clipId: string;
    }
  | {
      type: 'ADD_ADJUSTMENT_LAYER';
      startFrame: number;
      durationFrames: number;
      name?: string;
      initialPreset?: PresetDefinition;
    }
  | {
      type: 'PASTE_CLIP_ATTRIBUTES';
      targetClipId: string;
      snapshot: ClipAttributeSnapshot;
      includePresetStack?: boolean;
      includeColor?: boolean;
      includeTransform?: boolean;
      includeAudio?: boolean;
    }
  | {
      type: 'SAVE_CUSTOM_PRESET';
      preset: PresetDefinition;
    }
  | {
      type: 'DELETE_CUSTOM_PRESET';
      presetId: string;
    }
  | {
      type: 'IMPORT_PRESET_BUNDLE';
      presets: PresetDefinition[];
      shortcutProfile?: ShortcutProfileId;
    }
  | {
      type: 'APPLY_TRANSITION_PRESET';
      trackId: string;
      afterClipId?: string;
      transitionType: RichTransitionType;
      name: string;
      durationSec: number;
      audioSweep?: boolean;
    }
  | {
      type: 'SET_SHORTCUT_PROFILE';
      profile: ShortcutProfileId;
    }
  | {
      type: 'SET_PRESET_KEYFRAME';
      clipId: string;
      itemId: string;
      paramKey: string;
      frame: number;
      value: number;
      easing?: EasingMode;
      handles?: [number, number, number, number];
    }
  | {
      type: 'REMOVE_PRESET_KEYFRAME';
      clipId: string;
      itemId: string;
      paramKey: string;
      keyframeId: string;
    }
  | {
      type: 'SET_PRESET_KEYFRAME_EASING';
      clipId: string;
      itemId: string;
      paramKey: string;
      keyframeId: string;
      easing: EasingMode;
      handles?: [number, number, number, number];
    }
  | {
      type: 'UPDATE_CLIP_MASK';
      clipId: string;
      mask: Partial<ClipMaskSettings>;
    }
  | {
      type: 'SET_CLIP_SPEED_RAMP';
      clipId: string;
      speedRamp: SpeedRampConfig | null;
    }
  | {
      type: 'APPLY_BEAT_MARKERS';
      markers: OtioMarker[];
      clearPreviousBeats?: boolean;
    }
  | {
      type: 'ADD_CAPTION_BLOCK';
      startFrame: number;
      durationFrames: number;
      text: string;
    }
  | {
      type: 'DELETE_CAPTION_BLOCK';
      segmentId: string;
    }
  | {
      type: 'ADD_WATERMARK_REMOVAL';
      clipId: string;
      region: WatermarkRemovalRegion;
    }
  | {
      type: 'UPDATE_WATERMARK_REMOVAL';
      clipId: string;
      regionId: string;
      patch: Partial<WatermarkRemovalRegion>;
    }
  | {
      type: 'REMOVE_WATERMARK_REMOVAL';
      clipId: string;
      regionId: string;
    }
  | {
      type: 'CLEAR_WATERMARK_REMOVALS';
      clipId: string;
    }
  | {
      type: 'UPDATE_TEXT_OVERLAY';
      clipId: string;
      patch: Partial<TextOverlayStyle>;
    }
  | {
      type: 'UPDATE_TRANSITION_DURATION';
      trackId: string;
      transitionId: string;
      durationSec: number;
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
      found.clip.metadata['ntkcutstudio.pro'] = pro;
      return { next, changed: true, label: `Pro Edit ${found.clip.name}` };
    }

    case 'UPDATE_SIMPLE_MACRO': {
      // Strictly non-destructive: writes ONLY to `cutcraft.simple` / `ntkcutstudio.simple`, preserving Pro intact!
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Simple Macro' };
      const updatedSimple = {
        ...found.clip.metadata['cutcraft.simple'],
        ...cmd.modifiers,
      };
      found.clip.metadata['cutcraft.simple'] = updatedSimple;
      found.clip.metadata['ntkcutstudio.simple'] = updatedSimple;
      return { next, changed: true, label: `Macro Adjust ${found.clip.name}` };
    }

    case 'RESET_PRO_EDITS': {
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Reset Pro Edits' };
      const preservedText = found.clip.metadata['cutcraft.pro'].textOverlay;
      const freshPro = defaultProMetadata(
        preservedText ? { textOverlay: preservedText } : undefined
      );
      found.clip.metadata['cutcraft.pro'] = freshPro;
      found.clip.metadata['ntkcutstudio.pro'] = freshPro;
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
      if (cmd.patch.safeZoneOverlay !== undefined) settings.safeZoneOverlay = cmd.patch.safeZoneOverlay;
      return { next, changed: true, label: 'Update Project Settings' };
    }

    case 'APPLY_SLIDESHOW': {
      const cfg: SlideshowConfig = JSON.parse(JSON.stringify(cmd.config));
      if (!cfg.slides || cfg.slides.length === 0) {
        return { next: current, changed: false, label: 'Apply Slideshow' };
      }

      const settings = next.metadata['cutcraft.settings'];
      settings.aspectRatio = cfg.aspectRatio;
      if (cfg.aspectRatio === '9:16') {
        settings.width = 1080;
        settings.height = 1920;
      } else if (cfg.aspectRatio === '1:1') {
        settings.width = 1080;
        settings.height = 1080;
      } else {
        settings.width = 1920;
        settings.height = 1080;
      }

      // Resolve selected music reference (if any) from mediaBin
      const musicRef = cfg.musicMediaId
        ? next.metadata['cutcraft.mediaBin'].find((m) => m.id === cfg.musicMediaId) || null
        : null;
      const musicDurFrames = musicRef ? musicRef.available_range.duration.value : null;

      // Compute exact integer RationalTime slide durations
      const durations = computeSlideDurationsFrames(cfg.slides, cfg, musicDurFrames, fps);
      const totalSlideshowFrames = durations.reduce((acc, d) => acc + d, 0);

      // Locate V1 (primary slides), V2 (titles/captions), and A1 (music track)
      const v1 =
        tracks.find((t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V1') ||
        tracks.find((t) => t.kind === 'Video');
      const v2 = tracks.find((t) => t.kind === 'Video' && t.id !== v1?.id);
      const a1 =
        tracks.find((t) => t.kind === 'Audio' && t.metadata['cutcraft.track'].code === 'A1') ||
        tracks.find((t) => t.kind === 'Audio');

      if (!v1 || v1.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Apply Slideshow' };
      }

      // Index existing V1 clips by ID so any Pro-edited slide is preserved with ZERO data loss
      const existingById = new Map<string, OtioClip>();
      for (const child of v1.children) {
        if (child.OTIO_SCHEMA === 'Clip.2') {
          existingById.set(child.id, child);
        }
      }

      const rebuiltV1: OtioTrack['children'] = [];
      let cursorFrame = 0;
      const slideStarts: number[] = [];

      for (let i = 0; i < cfg.slides.length; i++) {
        const slide = cfg.slides[i];
        const durFrames = durations[i];
        const existingClip = existingById.get(slide.clipId) || null;
        const clip = buildSlideshowClipForSlide(slide, i, durFrames, cfg, fps, existingClip, false);
        rebuiltV1.push(clip);
        slideStarts.push(cursorFrame);
        cursorFrame += durFrames;

        if (i < cfg.slides.length - 1) {
          rebuiltV1.push(buildSlideshowTransition(i, cfg, fps, Math.min(durFrames, durations[i + 1])));
        }
      }
      v1.children = rebuiltV1;
      normalizeTrackGaps(v1, fps);

      // Build optional cohesive theme Title Card + slide captions on V2
      if (v2 && !v2.metadata['cutcraft.track'].locked) {
        const theme = SLIDESHOW_THEMES[cfg.themeId] || SLIDESHOW_THEMES['travel-story'];
        // Preserve any slideshow title manually edited in Pro Mode; clear unrelated starter overlays
        v2.children = v2.children.filter(
          (c) =>
            c.OTIO_SCHEMA === 'Clip.2' &&
            Boolean(c.metadata['ntkcutstudio.slideshow']) &&
            c.metadata['cutcraft.pro'].hasProEdits
        );
        normalizeTrackGaps(v2, fps);

        if (cfg.includeTitleCards) {
          const titleItems: Array<{ start: number; dur: number; text: string; id: string }> = [];
          if (cfg.titleText.trim()) {
            const firstDur = Math.min(durations[0] || fps * 3, fps * 4);
            titleItems.push({
              id: 'slide-title-opening',
              start: 0,
              dur: Math.max(20, firstDur),
              text: cfg.titleText.trim(),
            });
          }
          for (let i = 0; i < cfg.slides.length; i++) {
            const cap = cfg.slides[i].caption?.trim();
            if (cap && !(i === 0 && cfg.titleText.trim())) {
              titleItems.push({
                id: `slide-caption-${cfg.slides[i].id}`,
                start: slideStarts[i],
                dur: Math.max(20, Math.min(durations[i], fps * 4)),
                text: cap,
              });
            }
          }

          for (const item of titleItems) {
            const titleMedia: MediaReference = {
              OTIO_SCHEMA: 'GeneratorReference.1',
              id: `${item.id}-ref`,
              name: item.text.slice(0, 24),
              target_url: 'generator://slideshow-title',
              available_range: timeRange(zeroTime(fps), rationalTime(item.dur, fps)),
              media_kind: 'text',
              width: settings.width,
              height: settings.height,
              fps,
              binFolder: 'Graphics',
              metadata: {},
            };
            const proMeta = defaultProMetadata({
              textOverlay: {
                text: item.text,
                fontSize: theme.titleFontSize,
                color: theme.titleColor,
                backgroundColor: theme.titleBg,
                positionY: 0.82,
                fontWeight: 700,
              },
            });
            const simpleMeta = defaultSimpleModifiers();
            const titleClip: OtioClip = {
              OTIO_SCHEMA: 'Clip.2',
              id: item.id,
              name: item.text,
              media_reference: titleMedia,
              source_range: timeRange(zeroTime(fps), rationalTime(item.dur, fps)),
              effects: [],
              markers: [],
              enabled: true,
              metadata: {
                'cutcraft.pro': proMeta,
                'cutcraft.simple': simpleMeta,
                'cutcraft.sync': { role: 'overlay' },
                'cutcraft.colorTag': 'amber',
                'ntkcutstudio.pro': proMeta,
                'ntkcutstudio.simple': simpleMeta,
                'ntkcutstudio.slideshow': {
                  slideId: item.id,
                  themeId: cfg.themeId,
                  collageLayout: 'single',
                  framingMode: cfg.framingMode,
                },
              },
            };
            insertClipAtFrame(v2, titleClip, item.start, fps);
          }
        }
      }

      // Attach slideshow music track on A1 with optional auto-fade-out volume keyframes
      if (a1 && !a1.metadata['cutcraft.track'].locked) {
        if (musicRef) {
          const musicDur = Math.max(15, Math.min(totalSlideshowFrames, musicRef.available_range.duration.value));
          const fadeFrames = Math.min(Math.round(fps * 2), Math.floor(musicDur / 3));
          const volumeKeyframes: Keyframe[] = cfg.autoFadeOutMusic
            ? [
                {
                  id: 'music-fade-start',
                  time: rationalTime(Math.max(0, musicDur - fadeFrames), fps),
                  value: 0.85,
                  easing: 'ease-out',
                },
                {
                  id: 'music-fade-end',
                  time: rationalTime(musicDur, fps),
                  value: 0.0,
                  easing: 'ease-out',
                },
              ]
            : [];

          const musicPro = defaultProMetadata({
            audio: {
              volume: 0.85,
              pan: 0,
              highPassHz: 40,
              noiseReduction: 0,
              eqLowDb: 0,
              eqMidDb: 0,
              eqHighDb: 0,
              compressorThresholdDb: -16,
              compressorRatio: 2.0,
              autoDuck: false,
              routingBus: 'Music',
            },
            keyframes: volumeKeyframes.length > 0 ? { volume: volumeKeyframes } : {},
          });
          const musicSimple = defaultSimpleModifiers();
          const musicClip: OtioClip = {
            OTIO_SCHEMA: 'Clip.2',
            id: 'slideshow-music-01',
            name: musicRef.name,
            media_reference: musicRef,
            source_range: timeRange(zeroTime(fps), rationalTime(musicDur, fps)),
            effects: [],
            markers: [],
            enabled: true,
            metadata: {
              'cutcraft.pro': musicPro,
              'cutcraft.simple': musicSimple,
              'cutcraft.sync': { role: 'music' },
              'cutcraft.colorTag': 'blue',
              'ntkcutstudio.pro': musicPro,
              'ntkcutstudio.simple': musicSimple,
              'ntkcutstudio.slideshow': {
                slideId: 'music',
                themeId: cfg.themeId,
                collageLayout: 'single',
                framingMode: cfg.framingMode,
              },
            },
          };
          a1.children = [musicClip];
        } else {
          // Silence chosen: remove slideshow-generated music clip while preserving manual audio
          a1.children = a1.children.filter(
            (c) => !(c.OTIO_SCHEMA === 'Clip.2' && c.id === 'slideshow-music-01')
          );
        }
      }

      // Persist canonical slideshow state under ntkcutstudio.slideshow
      cfg.enabled = true;
      next.metadata['ntkcutstudio.slideshow'] = cfg;
      return {
        next,
        changed: true,
        label: `Apply Slideshow (${SLIDESHOW_THEMES[cfg.themeId].name})`,
      };
    }

    case 'RESET_SLIDE_TO_THEME': {
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Reset Slide to Theme' };
      const cfg = next.metadata['ntkcutstudio.slideshow'] as SlideshowConfig | undefined;
      if (!cfg) {
        // Fallback to standard Pro reset if no slideshow config exists
        const freshPro = defaultProMetadata();
        found.clip.metadata['cutcraft.pro'] = freshPro;
        found.clip.metadata['ntkcutstudio.pro'] = freshPro;
        return { next, changed: true, label: `Reset ${found.clip.name}` };
      }

      const slideIdx = cfg.slides.findIndex((s) => s.clipId === cmd.clipId);
      const slide = slideIdx >= 0 ? cfg.slides[slideIdx] : null;
      if (!slide) {
        const freshPro = defaultProMetadata();
        found.clip.metadata['cutcraft.pro'] = freshPro;
        found.clip.metadata['ntkcutstudio.pro'] = freshPro;
        return { next, changed: true, label: `Reset ${found.clip.name}` };
      }

      const rebuilt = buildSlideshowClipForSlide(
        slide,
        slideIdx,
        found.clip.source_range.duration.value,
        cfg,
        fps,
        found.clip,
        true
      );
      found.track.children[found.index] = rebuilt;
      return { next, changed: true, label: `Reset Slide "${found.clip.name}" to Theme` };
    }

    case 'IMPORT_SRT_CAPTIONS': {
      next.metadata['cutcraft.transcript'] = cmd.segments;
      let overlayTrack = tracks.find(
        (t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V2'
      );
      if (!overlayTrack) {
        overlayTrack = tracks.find((t) => t.kind === 'Video');
      }
      if (overlayTrack && !overlayTrack.metadata['cutcraft.track'].locked) {
        overlayTrack.children = overlayTrack.children.filter(
          (c) => !(c.OTIO_SCHEMA === 'Clip.2' && c.metadata['cutcraft.sync']?.role === 'caption')
        );
        normalizeTrackGaps(overlayTrack, fps);

        for (const seg of cmd.segments) {
          const dur = Math.max(10, seg.end.value - seg.start.value);
          const capMedia: MediaReference = {
            OTIO_SCHEMA: 'GeneratorReference.1',
            id: nextId('srt-ref'),
            name: seg.text.slice(0, 24),
            target_url: 'generator://srt-caption',
            available_range: timeRange(zeroTime(fps), rationalTime(dur, fps)),
            media_kind: 'text',
            width: next.metadata['cutcraft.settings'].width,
            height: next.metadata['cutcraft.settings'].height,
            fps,
            binFolder: 'AI_Assets',
            metadata: {},
          };
          const proMeta = defaultProMetadata({
            textOverlay: {
              text: seg.text,
              fontSize: 38,
              color: '#ffffff',
              backgroundColor: 'rgba(15, 17, 23, 0.78)',
              positionY: 0.84,
              fontWeight: 600,
            },
          });
          const simpleMeta = defaultSimpleModifiers();
          const capClip: OtioClip = {
            OTIO_SCHEMA: 'Clip.2',
            id: nextId('srt-cap'),
            name: seg.text,
            media_reference: capMedia,
            source_range: timeRange(zeroTime(fps), rationalTime(dur, fps)),
            effects: [],
            markers: [],
            enabled: true,
            metadata: {
              'cutcraft.pro': proMeta,
              'cutcraft.simple': simpleMeta,
              'cutcraft.sync': { role: 'caption' },
              'cutcraft.colorTag': 'amber',
              'ntkcutstudio.pro': proMeta,
              'ntkcutstudio.simple': simpleMeta,
            },
          };
          insertClipAtFrame(overlayTrack, capClip, seg.start.value, fps);
        }
      }
      return { next, changed: true, label: `Import ${cmd.segments.length} SRT Captions` };
    }

    case 'ADD_PRESET_TO_STACK': {
      const found = findClipById(next, cmd.clipId);
      if (!found || found.track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Add Preset' };
      }

      let targetClip = found.clip;

      // If applying a Text Style preset while a non-text video clip is selected,
      // apply it to an existing V2 text overlay or auto-create a styled Text Overlay clip on V2
      // so the user immediately sees the styled text on screen!
      if (cmd.preset.category === 'text' && !targetClip.metadata['cutcraft.pro'].textOverlay) {
        const v2 =
          tracks.find((t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V2') ||
          tracks.find((t) => t.kind === 'Video' && t.id !== found.track.id);
        if (v2 && !v2.metadata['cutcraft.track'].locked) {
          const layout = getTrackLayout(v2, fps);
          const refFrame = cmd.playheadFrame ?? found.startFrame;
          const activeTextEntry =
            layout.find(
              (e) =>
                e.item.OTIO_SCHEMA === 'Clip.2' &&
                Boolean(e.item.metadata['cutcraft.pro'].textOverlay) &&
                refFrame >= e.start.value &&
                refFrame < e.end.value
            ) ||
            layout.find(
              (e) =>
                e.item.OTIO_SCHEMA === 'Clip.2' &&
                Boolean(e.item.metadata['cutcraft.pro'].textOverlay)
            );
          if (activeTextEntry && activeTextEntry.item.OTIO_SCHEMA === 'Clip.2') {
            targetClip = activeTextEntry.item;
          } else {
            const durFrames = Math.max(fps * 3, Math.min(fps * 5, found.clip.source_range.duration.value));
            const titleId = nextId('txt');
            const titleMedia: MediaReference = {
              OTIO_SCHEMA: 'GeneratorReference.1',
              id: `${titleId}-ref`,
              name: cmd.preset.name,
              target_url: 'generator://text-style',
              available_range: timeRange(zeroTime(fps), rationalTime(durFrames, fps)),
              media_kind: 'text',
              width: next.metadata['cutcraft.settings'].width,
              height: next.metadata['cutcraft.settings'].height,
              fps,
              binFolder: 'Graphics',
              metadata: {},
            };
            const proMeta = defaultProMetadata({
              hasProEdits: true,
              textOverlay: {
                text: 'YOUR TITLE HERE',
                fontSize: cmd.preset.params.textFontSize ?? 52,
                color: cmd.preset.params.textColor ?? '#ffffff',
                backgroundColor: cmd.preset.params.textBgColor ?? 'rgba(15, 23, 42, 0.72)',
                positionY: cmd.preset.params.textPositionY ?? 0.78,
                fontWeight: 700,
              },
            });
            const simpleMeta = defaultSimpleModifiers();
            const newTextClip: OtioClip = {
              OTIO_SCHEMA: 'Clip.2',
              id: titleId,
              name: `${cmd.preset.name} Title`,
              media_reference: titleMedia,
              source_range: timeRange(zeroTime(fps), rationalTime(durFrames, fps)),
              effects: [],
              markers: [],
              enabled: true,
              metadata: {
                'cutcraft.pro': proMeta,
                'cutcraft.simple': simpleMeta,
                'cutcraft.sync': { role: 'overlay' },
                'cutcraft.colorTag': 'amber',
                'ntkcutstudio.pro': proMeta,
                'ntkcutstudio.simple': simpleMeta,
              },
            };
            insertClipAtFrame(v2, newTextClip, Math.max(0, Math.round(refFrame)), fps);
            targetClip = newTextClip;
          }
        }
      }

      const existing = targetClip.metadata['ntkcutstudio.presetStack'] || [];
      const itemsToAdd: PresetStackItem[] =
        cmd.preset.bundledStack && cmd.preset.bundledStack.length > 0
          ? cmd.preset.bundledStack.map((item) => ({
              ...JSON.parse(JSON.stringify(item)),
              id: nextId('pstk'),
            }))
          : [createPresetStackItemFromDef(cmd.preset, nextId('s'))];

      targetClip.metadata['ntkcutstudio.presetStack'] = [...existing, ...itemsToAdd];
      targetClip.metadata['cutcraft.pro'].hasProEdits = true;
      targetClip.metadata['ntkcutstudio.pro'] = targetClip.metadata['cutcraft.pro'];

      // Also apply text preset styling directly if target clip is a text/caption overlay
      if (cmd.preset.category === 'text' && targetClip.metadata['cutcraft.pro'].textOverlay) {
        const to = targetClip.metadata['cutcraft.pro'].textOverlay;
        if (cmd.preset.params.textFontSize) to.fontSize = cmd.preset.params.textFontSize;
        if (cmd.preset.params.textColor) to.color = cmd.preset.params.textColor;
        if (cmd.preset.params.textBgColor) to.backgroundColor = cmd.preset.params.textBgColor;
        if (cmd.preset.params.textPositionY) to.positionY = cmd.preset.params.textPositionY;
      }

      return {
        next,
        changed: true,
        label: `Stack Preset: ${cmd.preset.name}`,
      };
    }

    case 'UPDATE_PRESET_STACK_ITEM': {
      const found = findClipById(next, cmd.clipId);
      if (!found || found.track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Update Preset Layer' };
      }
      const stack = found.clip.metadata['ntkcutstudio.presetStack'] || [];
      const item = stack.find((s) => s.id === cmd.itemId);
      if (!item) return { next: current, changed: false, label: 'Update Preset Layer' };

      if (cmd.patch.enabled !== undefined) item.enabled = cmd.patch.enabled;
      if (cmd.patch.intensity !== undefined) {
        item.intensity = Math.max(0, Math.min(100, Math.round(cmd.patch.intensity)));
      }
      if (cmd.patch.blendMode !== undefined) item.blendMode = cmd.patch.blendMode;
      if (cmd.patch.params) {
        item.params = { ...item.params, ...cmd.patch.params };
      }
      found.clip.metadata['cutcraft.pro'].hasProEdits = true;
      found.clip.metadata['ntkcutstudio.pro'] = found.clip.metadata['cutcraft.pro'];
      return { next, changed: true, label: `Adjust Preset: ${item.name}` };
    }

    case 'REORDER_PRESET_STACK': {
      const found = findClipById(next, cmd.clipId);
      if (!found || found.track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Reorder Preset Stack' };
      }
      const stack = found.clip.metadata['ntkcutstudio.presetStack'] || [];
      if (
        cmd.fromIndex < 0 ||
        cmd.toIndex < 0 ||
        cmd.fromIndex >= stack.length ||
        cmd.toIndex >= stack.length ||
        cmd.fromIndex === cmd.toIndex
      ) {
        return { next: current, changed: false, label: 'Reorder Preset Stack' };
      }
      const [moved] = stack.splice(cmd.fromIndex, 1);
      stack.splice(cmd.toIndex, 0, moved);
      found.clip.metadata['ntkcutstudio.presetStack'] = stack;
      return { next, changed: true, label: `Reorder Preset: ${moved.name}` };
    }

    case 'REMOVE_PRESET_FROM_STACK': {
      const found = findClipById(next, cmd.clipId);
      if (!found || found.track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Remove Preset' };
      }
      const stack = found.clip.metadata['ntkcutstudio.presetStack'] || [];
      const nextStack = stack.filter((s) => s.id !== cmd.itemId);
      if (nextStack.length === stack.length) {
        return { next: current, changed: false, label: 'Remove Preset' };
      }
      found.clip.metadata['ntkcutstudio.presetStack'] = nextStack;
      return { next, changed: true, label: 'Remove Preset Layer' };
    }

    case 'CLEAR_PRESET_STACK': {
      const found = findClipById(next, cmd.clipId);
      if (!found || found.track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Clear Preset Stack' };
      }
      found.clip.metadata['ntkcutstudio.presetStack'] = [];
      return { next, changed: true, label: `Clear Presets on ${found.clip.name}` };
    }

    case 'ADD_ADJUSTMENT_LAYER': {
      const v2 =
        tracks.find((t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V2') ||
        tracks.find((t) => t.kind === 'Video');
      if (!v2 || v2.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Add Adjustment Layer' };
      }
      const dur = Math.max(15, Math.round(cmd.durationFrames));
      const adjId = nextId('adj');
      const adjMedia: MediaReference = {
        OTIO_SCHEMA: 'GeneratorReference.1',
        id: `${adjId}-ref`,
        name: cmd.name || 'Adjustment Layer',
        target_url: 'generator://adjustment-layer',
        available_range: timeRange(zeroTime(fps), rationalTime(dur, fps)),
        media_kind: 'generator',
        width: next.metadata['cutcraft.settings'].width,
        height: next.metadata['cutcraft.settings'].height,
        fps,
        binFolder: 'Graphics',
        metadata: {},
      };
      const proMeta = defaultProMetadata({ hasProEdits: true });
      const simpleMeta = defaultSimpleModifiers();
      const initialStack: PresetStackItem[] = cmd.initialPreset
        ? [createPresetStackItemFromDef(cmd.initialPreset, nextId('s'))]
        : [];
      const adjClip: OtioClip = {
        OTIO_SCHEMA: 'Clip.2',
        id: adjId,
        name: cmd.name || (cmd.initialPreset ? `Adj: ${cmd.initialPreset.name}` : 'Adjustment Layer'),
        media_reference: adjMedia,
        source_range: timeRange(zeroTime(fps), rationalTime(dur, fps)),
        effects: [],
        markers: [],
        enabled: true,
        metadata: {
          'cutcraft.pro': proMeta,
          'cutcraft.simple': simpleMeta,
          'cutcraft.sync': { role: 'overlay' },
          'cutcraft.colorTag': 'purple',
          'ntkcutstudio.pro': proMeta,
          'ntkcutstudio.simple': simpleMeta,
          'ntkcutstudio.isAdjustmentLayer': true,
          'ntkcutstudio.presetStack': initialStack,
        },
      };
      insertClipAtFrame(v2, adjClip, Math.max(0, Math.round(cmd.startFrame)), fps);
      return { next, changed: true, label: `Add ${adjClip.name}` };
    }

    case 'PASTE_CLIP_ATTRIBUTES': {
      const found = findClipById(next, cmd.targetClipId);
      if (!found || found.track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Paste Attributes' };
      }
      const includeStack = cmd.includePresetStack ?? true;
      const includeColor = cmd.includeColor ?? true;
      const includeTransform = cmd.includeTransform ?? false;
      const includeAudio = cmd.includeAudio ?? true;

      if (includeStack) {
        found.clip.metadata['ntkcutstudio.presetStack'] = cmd.snapshot.presetStack.map((item) => ({
          ...JSON.parse(JSON.stringify(item)),
          id: nextId('pstk'),
        }));
      }
      if (includeColor && cmd.snapshot.color) {
        found.clip.metadata['cutcraft.pro'].color = { ...cmd.snapshot.color };
      }
      if (includeTransform && cmd.snapshot.transform) {
        found.clip.metadata['cutcraft.pro'].transform = { ...cmd.snapshot.transform };
      }
      if (includeAudio && cmd.snapshot.audio) {
        found.clip.metadata['cutcraft.pro'].audio = { ...cmd.snapshot.audio };
      }
      found.clip.metadata['cutcraft.pro'].hasProEdits = true;
      found.clip.metadata['ntkcutstudio.pro'] = found.clip.metadata['cutcraft.pro'];
      return {
        next,
        changed: true,
        label: `Paste Attributes onto ${found.clip.name}`,
      };
    }

    case 'SAVE_CUSTOM_PRESET': {
      const existing = next.metadata['ntkcutstudio.customPresets'] || [];
      const filtered = existing.filter((p) => p.id !== cmd.preset.id);
      next.metadata['ntkcutstudio.customPresets'] = [
        { ...JSON.parse(JSON.stringify(cmd.preset)), isUserCustom: true },
        ...filtered,
      ];
      return { next, changed: true, label: `Save Custom Preset: ${cmd.preset.name}` };
    }

    case 'DELETE_CUSTOM_PRESET': {
      const existing = next.metadata['ntkcutstudio.customPresets'] || [];
      const filtered = existing.filter((p) => p.id !== cmd.presetId);
      if (filtered.length === existing.length) {
        return { next: current, changed: false, label: 'Delete Custom Preset' };
      }
      next.metadata['ntkcutstudio.customPresets'] = filtered;
      return { next, changed: true, label: 'Delete Custom Preset' };
    }

    case 'IMPORT_PRESET_BUNDLE': {
      const existing = next.metadata['ntkcutstudio.customPresets'] || [];
      const byId = new Map<string, PresetDefinition>();
      for (const p of existing) byId.set(p.id, p);
      for (const p of cmd.presets) {
        byId.set(p.id, { ...JSON.parse(JSON.stringify(p)), isUserCustom: true });
      }
      next.metadata['ntkcutstudio.customPresets'] = Array.from(byId.values());
      if (cmd.shortcutProfile) {
        next.metadata['ntkcutstudio.shortcutProfile'] = cmd.shortcutProfile;
      }
      return {
        next,
        changed: true,
        label: `Import ${cmd.presets.length} Custom Preset${cmd.presets.length === 1 ? '' : 's'}`,
      };
    }

    case 'APPLY_TRANSITION_PRESET': {
      const track =
        getTrack(cmd.trackId) ||
        tracks.find((t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V1') ||
        tracks.find((t) => t.kind === 'Video');
      if (!track || track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Apply Transition' };
      }

      // Locate target cut point after afterClipId, or automatically pick the first valid adjacent clip cut
      let targetIdx = cmd.afterClipId
        ? track.children.findIndex(
            (c) => c.OTIO_SCHEMA === 'Clip.2' && c.id === cmd.afterClipId
          )
        : -1;

      // Ensure there is an incoming clip after targetIdx (skip existing transition if present)
      const findNextClipIndex = (idx: number) => {
        for (let i = idx + 1; i < track.children.length; i++) {
          if (track.children[i].OTIO_SCHEMA === 'Clip.2') return i;
          if (track.children[i].OTIO_SCHEMA === 'Gap.1') return -1;
        }
        return -1;
      };

      if (targetIdx < 0 || findNextClipIndex(targetIdx) < 0) {
        targetIdx = -1;
        for (let i = 0; i < track.children.length - 1; i++) {
          if (track.children[i].OTIO_SCHEMA === 'Clip.2' && findNextClipIndex(i) >= 0) {
            targetIdx = i;
            break;
          }
        }
      }

      if (targetIdx < 0) {
        return { next: current, changed: false, label: 'Apply Transition' };
      }

      const leftClip = track.children[targetIdx] as OtioClip;
      const rightIdx = findNextClipIndex(targetIdx);
      const rightClip = track.children[rightIdx] as OtioClip;

      // Auto-fit transition duration safely so it never exceeds 40% of either adjacent clip
      const desiredFrames = Math.max(8, Math.round(cmd.durationSec * fps));
      const maxAllowed = Math.max(
        8,
        Math.floor(
          Math.min(
            leftClip.source_range.duration.value,
            rightClip.source_range.duration.value
          ) * 0.4
        )
      );
      const fittedFrames = Math.min(desiredFrames, maxAllowed);
      const half = Math.max(4, Math.floor(fittedFrames / 2));

      const tr: OtioTransition = {
        OTIO_SCHEMA: 'Transition.1',
        id: nextId('tr'),
        name: cmd.name,
        transition_type: cmd.transitionType,
        in_offset: rationalTime(half, fps),
        out_offset: rationalTime(fittedFrames - half, fps),
        metadata: {
          audioSweep: Boolean(cmd.audioSweep),
        },
      };

      if (track.children[targetIdx + 1]?.OTIO_SCHEMA === 'Transition.1') {
        track.children[targetIdx + 1] = tr;
      } else {
        track.children.splice(targetIdx + 1, 0, tr);
      }
      return { next, changed: true, label: `Apply Transition: ${cmd.name}` };
    }

    case 'SET_SHORTCUT_PROFILE': {
      next.metadata['ntkcutstudio.shortcutProfile'] = cmd.profile;
      return { next, changed: true, label: `Switch Shortcuts: ${cmd.profile}` };
    }

    case 'SET_PRESET_KEYFRAME': {
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Set Preset Keyframe' };
      const stack = found.clip.metadata['ntkcutstudio.presetStack'] || [];
      const item = stack.find((s) => s.id === cmd.itemId);
      if (!item) return { next: current, changed: false, label: 'Set Preset Keyframe' };
      if (!item.keyframes) item.keyframes = {};
      const list = item.keyframes[cmd.paramKey] || [];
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
          id: nextId('pkf'),
          time: { OTIO_SCHEMA: 'RationalTime.1', value: clampedFrame, rate: fps },
          value: cmd.value,
          easing: cmd.easing || 'bezier',
          handles: cmd.handles || [0.42, 0, 0.58, 1],
        });
        list.sort((a, b) => a.time.value - b.time.value);
      }
      item.keyframes[cmd.paramKey] = list;
      found.clip.metadata['cutcraft.pro'].hasProEdits = true;
      return { next, changed: true, label: `Keyframe ${item.name} (${cmd.paramKey})` };
    }

    case 'REMOVE_PRESET_KEYFRAME': {
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Remove Preset Keyframe' };
      const stack = found.clip.metadata['ntkcutstudio.presetStack'] || [];
      const item = stack.find((s) => s.id === cmd.itemId);
      if (!item || !item.keyframes?.[cmd.paramKey]) {
        return { next: current, changed: false, label: 'Remove Preset Keyframe' };
      }
      item.keyframes[cmd.paramKey] = item.keyframes[cmd.paramKey].filter(
        (k) => k.id !== cmd.keyframeId
      );
      return { next, changed: true, label: `Remove Preset Keyframe` };
    }

    case 'SET_PRESET_KEYFRAME_EASING': {
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Set Preset Keyframe Easing' };
      const stack = found.clip.metadata['ntkcutstudio.presetStack'] || [];
      const item = stack.find((s) => s.id === cmd.itemId);
      const kf = item?.keyframes?.[cmd.paramKey]?.find((k) => k.id === cmd.keyframeId);
      if (!kf) return { next: current, changed: false, label: 'Set Preset Keyframe Easing' };
      kf.easing = cmd.easing;
      if (cmd.handles) kf.handles = cmd.handles;
      return { next, changed: true, label: `Preset Easing: ${cmd.easing}` };
    }

    case 'UPDATE_CLIP_MASK': {
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Update Mask' };
      const pro = found.clip.metadata['cutcraft.pro'];
      const baseMask: ClipMaskSettings = pro.mask || {
        enabled: false,
        shape: 'circle',
        centerX: 0.5,
        centerY: 0.5,
        width: 0.65,
        height: 0.65,
        rotationDeg: 0,
        feather: 0.15,
        invert: false,
      };
      pro.mask = { ...baseMask, ...cmd.mask };
      pro.hasProEdits = true;
      found.clip.metadata['ntkcutstudio.pro'] = pro;
      return { next, changed: true, label: `Mask (${pro.mask.shape}) on ${found.clip.name}` };
    }

    case 'SET_CLIP_SPEED_RAMP': {
      const found = findClipById(next, cmd.clipId);
      if (!found) return { next: current, changed: false, label: 'Speed Ramp' };
      const pro = found.clip.metadata['cutcraft.pro'];
      if (cmd.speedRamp === null) {
        delete pro.speedRamp;
      } else {
        pro.speedRamp = JSON.parse(JSON.stringify(cmd.speedRamp));
        pro.hasProEdits = true;
      }
      found.clip.metadata['ntkcutstudio.pro'] = pro;
      return {
        next,
        changed: true,
        label: cmd.speedRamp ? `Speed Ramp (${cmd.speedRamp.presetId})` : 'Clear Speed Ramp',
      };
    }

    case 'APPLY_BEAT_MARKERS': {
      const existing = next.metadata['cutcraft.markers'] || [];
      const preserved =
        cmd.clearPreviousBeats !== false
          ? existing.filter((m) => !m.metadata?.isBeat)
          : existing;
      next.metadata['cutcraft.markers'] = [...preserved, ...cmd.markers];
      return {
        next,
        changed: true,
        label: `Detect ${cmd.markers.length} Beat Markers`,
      };
    }

    case 'ADD_CAPTION_BLOCK': {
      const start = Math.max(0, Math.round(cmd.startFrame));
      const dur = Math.max(15, Math.round(cmd.durationFrames));
      const newSeg: TranscriptSegment = {
        id: nextId('cap-seg'),
        start: rationalTime(start, fps),
        end: rationalTime(start + dur, fps),
        text: cmd.text.trim() || 'New caption...',
        confidence: 1,
      };
      const updatedSegments = [...next.metadata['cutcraft.transcript'], newSeg].sort(
        (a, b) => a.start.value - b.start.value
      );
      return executeCommand(next, { type: 'AI_APPLY_CAPTIONS', segments: updatedSegments });
    }

    case 'DELETE_CAPTION_BLOCK': {
      const filtered = next.metadata['cutcraft.transcript'].filter((s) => s.id !== cmd.segmentId);
      if (filtered.length === next.metadata['cutcraft.transcript'].length) {
        return { next: current, changed: false, label: 'Delete Caption' };
      }
      return executeCommand(next, { type: 'AI_APPLY_CAPTIONS', segments: filtered });
    }

    case 'ADD_WATERMARK_REMOVAL': {
      const found = findClipById(next, cmd.clipId);
      if (!found || found.track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Add Watermark Removal' };
      }
      const pro = found.clip.metadata['cutcraft.pro'];
      const list = [...(pro.watermarkRemovals || [])];
      list.push(clampWatermarkRegion({ ...cmd.region, id: cmd.region.id || nextId('wm') }));
      pro.watermarkRemovals = list;
      pro.hasProEdits = true;
      found.clip.metadata['ntkcutstudio.pro'] = pro;
      return {
        next,
        changed: true,
        label: `Remove Watermark (${cmd.region.label || cmd.region.mode})`,
      };
    }

    case 'UPDATE_WATERMARK_REMOVAL': {
      const found = findClipById(next, cmd.clipId);
      if (!found || found.track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Update Watermark Removal' };
      }
      const pro = found.clip.metadata['cutcraft.pro'];
      const list = pro.watermarkRemovals || [];
      const idx = list.findIndex((r) => r.id === cmd.regionId);
      if (idx < 0) return { next: current, changed: false, label: 'Update Watermark Removal' };
      list[idx] = clampWatermarkRegion({ ...list[idx], ...cmd.patch });
      pro.watermarkRemovals = [...list];
      pro.hasProEdits = true;
      found.clip.metadata['ntkcutstudio.pro'] = pro;
      return {
        next,
        changed: true,
        label: `Adjust Watermark Area`,
      };
    }

    case 'REMOVE_WATERMARK_REMOVAL': {
      const found = findClipById(next, cmd.clipId);
      if (!found || found.track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Delete Watermark Area' };
      }
      const pro = found.clip.metadata['cutcraft.pro'];
      const prev = pro.watermarkRemovals || [];
      const filtered = prev.filter((r) => r.id !== cmd.regionId);
      if (filtered.length === prev.length) {
        return { next: current, changed: false, label: 'Delete Watermark Area' };
      }
      pro.watermarkRemovals = filtered;
      found.clip.metadata['ntkcutstudio.pro'] = pro;
      return { next, changed: true, label: 'Remove Watermark Area' };
    }

    case 'CLEAR_WATERMARK_REMOVALS': {
      const found = findClipById(next, cmd.clipId);
      if (!found || found.track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Clear Watermark Removals' };
      }
      const pro = found.clip.metadata['cutcraft.pro'];
      if (!pro.watermarkRemovals || pro.watermarkRemovals.length === 0) {
        return { next: current, changed: false, label: 'Clear Watermark Removals' };
      }
      pro.watermarkRemovals = [];
      found.clip.metadata['ntkcutstudio.pro'] = pro;
      return { next, changed: true, label: 'Clear Watermark Removals' };
    }

    case 'UPDATE_TEXT_OVERLAY': {
      const found = findClipById(next, cmd.clipId);
      if (!found || found.track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Edit Text Overlay' };
      }
      const pro = found.clip.metadata['cutcraft.pro'];
      const base: TextOverlayStyle = pro.textOverlay || {
        text: found.clip.name || 'Title',
        fontSize: 46,
        color: '#ffffff',
        backgroundColor: 'rgba(15, 23, 42, 0.72)',
        positionY: 0.8,
        fontWeight: 700,
      };
      pro.textOverlay = {
        ...base,
        ...cmd.patch,
        fontSize: Math.max(16, Math.min(120, Math.round(cmd.patch.fontSize ?? base.fontSize))),
        positionY: Math.max(0.08, Math.min(0.94, cmd.patch.positionY ?? base.positionY)),
      };
      if (cmd.patch.text !== undefined) {
        found.clip.name = cmd.patch.text.trim().slice(0, 40) || 'Title';
      }
      pro.hasProEdits = true;
      found.clip.metadata['ntkcutstudio.pro'] = pro;
      return { next, changed: true, label: 'Edit Text Style' };
    }

    case 'UPDATE_TRANSITION_DURATION': {
      const track = getTrack(cmd.trackId);
      if (!track || track.metadata['cutcraft.track'].locked) {
        return { next: current, changed: false, label: 'Update Transition Duration' };
      }
      const idx = track.children.findIndex(
        (c) => c.OTIO_SCHEMA === 'Transition.1' && c.id === cmd.transitionId
      );
      if (idx < 0) return { next: current, changed: false, label: 'Update Transition Duration' };
      const tr = track.children[idx] as OtioTransition;
      const prevClip = track.children[idx - 1];
      const nextClip = track.children[idx + 1];
      const maxFromNeighbors =
        prevClip?.OTIO_SCHEMA === 'Clip.2' && nextClip?.OTIO_SCHEMA === 'Clip.2'
          ? Math.max(
              8,
              Math.floor(
                Math.min(
                  prevClip.source_range.duration.value,
                  nextClip.source_range.duration.value
                ) * 0.45
              )
            )
          : Math.round(fps * 3);
      const desired = Math.max(8, Math.min(maxFromNeighbors, Math.round(cmd.durationSec * fps)));
      const half = Math.max(4, Math.floor(desired / 2));
      tr.in_offset = rationalTime(half, fps);
      tr.out_offset = rationalTime(desired - half, fps);
      return { next, changed: true, label: `Transition Duration (${cmd.durationSec.toFixed(1)}s)` };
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
