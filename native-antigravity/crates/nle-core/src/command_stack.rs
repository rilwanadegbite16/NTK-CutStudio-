//! Deterministic CommandStore (Apply / Undo / Redo) for canonical OTIO timelines.
//! Mirrors `src/core/commandStore.ts` with Dual-Mode preservation, sync-lock ripple,
//! preset stacking, adjustment layers, transitions, speed ramps, masks, captions, and watermarks.

use crate::otio_model::{
    create_gap, get_track_layout, ClipMaskSettings, Keyframe, MediaReference, OtioClip, OtioMarker,
    OtioTimeline, OtioTransition, ProClipMetadata, ProjectSettings, SimpleClipModifiers,
    TrackChild, TrackHeaderState, TrackKind, TranscriptSegment,
};
use crate::preset_registry::{
    create_preset_stack_item_from_def, PresetBlendMode, PresetDefinition, PresetEffectParams,
    PresetKeyframe, PresetStackItem, RichTransitionType, ShortcutProfileId,
};
use crate::rational_time::{RationalTime, TimeRange};
use crate::speed_ramp::SpeedRampConfig;
use crate::watermark_removal::{clamp_watermark_region, WatermarkRemovalRegion};
use serde_json::json;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyframeChannel {
    PositionX,
    PositionY,
    ScaleX,
    ScaleY,
    Rotation,
    Opacity,
    Volume,
}

#[derive(Debug, Clone)]
pub enum EditCommand {
    AddClip {
        track_id: String,
        clip: OtioClip,
        insert_index: Option<usize>,
    },
    RemoveClip {
        clip_id: String,
        ripple: bool,
    },
    SplitClip {
        clip_id: String,
        at_timeline_frame: i64,
    },
    RazorAll {
        at_timeline_frame: i64,
    },
    RippleTrimIn {
        clip_id: String,
        delta_frames: i64,
    },
    RippleTrimOut {
        clip_id: String,
        delta_frames: i64,
    },
    RollEdit {
        left_clip_id: String,
        right_clip_id: String,
        delta_frames: i64,
    },
    SlipClip {
        clip_id: String,
        delta_frames: i64,
    },
    RateStretch {
        clip_id: String,
        new_duration_frames: i64,
    },
    UpdateProClip {
        clip_id: String,
        pro: ProClipMetadata,
    },
    UpdateSimpleMacro {
        clip_id: String,
        simple: SimpleClipModifiers,
    },
    ResetProEdits {
        clip_id: String,
    },
    SetKeyframe {
        clip_id: String,
        channel: KeyframeChannel,
        keyframe: Keyframe,
    },
    RemoveKeyframe {
        clip_id: String,
        channel: KeyframeChannel,
        keyframe_id: String,
    },
    AddPresetToStack {
        clip_id: String,
        preset: PresetDefinition,
    },
    UpdatePresetStackItem {
        clip_id: String,
        item_id: String,
        enabled: Option<bool>,
        intensity: Option<f64>,
        blend_mode: Option<PresetBlendMode>,
        params: Option<PresetEffectParams>,
    },
    SetPresetKeyframe {
        clip_id: String,
        item_id: String,
        param_key: String,
        keyframe: PresetKeyframe,
    },
    RemovePresetStackItem {
        clip_id: String,
        item_id: String,
    },
    ReorderPresetStack {
        clip_id: String,
        from_index: usize,
        to_index: usize,
    },
    AddAdjustmentLayer {
        name: String,
        start_frame: i64,
        duration_frames: i64,
        initial_preset: Option<PresetDefinition>,
    },
    ApplyTransitionPreset {
        track_id: String,
        after_clip_id: String,
        transition_type: RichTransitionType,
        duration_frames: i64,
    },
    UpdateTransitionDuration {
        transition_id: String,
        duration_frames: i64,
    },
    RemoveTransition {
        transition_id: String,
    },
    SetSpeedRamp {
        clip_id: String,
        speed_ramp: Option<SpeedRampConfig>,
    },
    UpdateClipMask {
        clip_id: String,
        mask: Option<ClipMaskSettings>,
    },
    AddWatermarkRemoval {
        clip_id: String,
        region: WatermarkRemovalRegion,
    },
    UpdateWatermarkRemoval {
        clip_id: String,
        region_id: String,
        region: WatermarkRemovalRegion,
    },
    RemoveWatermarkRemoval {
        clip_id: String,
        region_id: String,
    },
    AddMarker {
        marker: OtioMarker,
    },
    RemoveMarker {
        marker_id: String,
    },
    AddCaptionBlock {
        segment: TranscriptSegment,
    },
    UpdateTranscriptSegment {
        segment_id: String,
        text: String,
        start: Option<RationalTime>,
        end: Option<RationalTime>,
    },
    DeleteCaptionBlock {
        segment_id: String,
    },
    UpdateTrackHeader {
        track_id: String,
        header: TrackHeaderState,
    },
    UpdateSettings {
        settings: ProjectSettings,
    },
    SetShortcutProfile {
        profile: ShortcutProfileId,
    },
}

#[derive(Debug, Clone)]
pub struct CommandStore {
    current: OtioTimeline,
    undo_stack: Vec<OtioTimeline>,
    redo_stack: Vec<OtioTimeline>,
    max_history: usize,
    id_counter: u64,
}

impl CommandStore {
    pub fn new(initial: OtioTimeline) -> Self {
        Self {
            current: initial,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            max_history: 150,
            id_counter: 1,
        }
    }

    pub fn state(&self) -> &OtioTimeline {
        &self.current
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    fn next_suffix(&mut self) -> String {
        let id = self.id_counter;
        self.id_counter += 1;
        id.to_string()
    }

    pub fn apply(&mut self, command: EditCommand) -> bool {
        let mut next = self.current.clone();
        let suffix = self.next_suffix();
        if !apply_command_mut(&mut next, command, &suffix) {
            return false;
        }
        self.undo_stack.push(self.current.clone());
        if self.undo_stack.len() > self.max_history {
            self.undo_stack.remove(0);
        }
        self.redo_stack.clear();
        self.current = next;
        true
    }

    pub fn undo(&mut self) -> bool {
        if let Some(prev) = self.undo_stack.pop() {
            self.redo_stack.push(self.current.clone());
            self.current = prev;
            true
        } else {
            false
        }
    }

    pub fn redo(&mut self) -> bool {
        if let Some(next) = self.redo_stack.pop() {
            self.undo_stack.push(self.current.clone());
            self.current = next;
            true
        } else {
            false
        }
    }
}

fn find_clip_mut<'a>(timeline: &'a mut OtioTimeline, clip_id: &str) -> Option<&'a mut OtioClip> {
    for track in &mut timeline.tracks.children {
        for child in &mut track.children {
            if let TrackChild::Clip(clip) = child {
                if clip.id == clip_id {
                    return Some(clip);
                }
            }
        }
    }
    None
}

fn split_clip_on_track(
    track: &mut crate::otio_model::OtioTrack,
    clip_id: Option<&str>,
    at_timeline_frame: i64,
    fps: f64,
    suffix: &str,
) -> bool {
    if track.metadata.track.locked {
        return false;
    }
    let layout: Vec<(usize, i64, i64, String)> = get_track_layout(track, fps)
        .into_iter()
        .filter_map(|e| match e.item {
            TrackChild::Clip(c) => Some((e.index, e.start.value, e.end.value, c.id.clone())),
            _ => None,
        })
        .collect();

    let target = layout.into_iter().find(|(_, start, end, id)| {
        let id_match = clip_id.map_or(true, |wanted| wanted == id);
        id_match && at_timeline_frame > *start && at_timeline_frame < *end
    });
    let Some((idx, start, _, _)) = target else {
        return false;
    };

    let TrackChild::Clip(orig) = track.children[idx].clone() else {
        return false;
    };
    let left_dur = at_timeline_frame - start;
    let right_dur = orig.source_range.duration.value - left_dur;
    if left_dur < 1 || right_dur < 1 {
        return false;
    }

    let mut left = orig.clone();
    left.source_range.duration = RationalTime::new(left_dur, fps);

    let mut right = orig;
    right.id = format!("{}-split-{}", right.id, suffix);
    right.source_range = TimeRange::new(
        RationalTime::new(right.source_range.start_time.value + left_dur, fps),
        RationalTime::new(right_dur, fps),
    );

    track.children.splice(
        idx..=idx,
        [TrackChild::Clip(left), TrackChild::Clip(right)],
    );
    true
}

fn apply_sync_lock_ripple(
    timeline: &mut OtioTimeline,
    source_track_id: &str,
    delta_frames: i64,
    fps: f64,
    suffix: &str,
) {
    if delta_frames == 0 {
        return;
    }
    for track in &mut timeline.tracks.children {
        if track.id == source_track_id
            || track.metadata.track.locked
            || !track.metadata.track.sync_locked
        {
            continue;
        }
        if delta_frames > 0 {
            if let Some(TrackChild::Gap(gap)) = track.children.first_mut() {
                gap.source_range.duration.value += delta_frames;
            } else if !track.children.is_empty() {
                track.children.insert(
                    0,
                    TrackChild::Gap(create_gap(
                        format!("sync-gap-{}-{}", track.id, suffix),
                        delta_frames,
                        fps,
                    )),
                );
            }
        } else {
            let trim = (-delta_frames).max(0);
            if let Some(TrackChild::Gap(gap)) = track.children.first_mut() {
                if gap.source_range.duration.value > trim {
                    gap.source_range.duration.value -= trim;
                } else {
                    track.children.remove(0);
                }
            }
        }
    }
}

fn apply_command_mut(timeline: &mut OtioTimeline, cmd: EditCommand, suffix: &str) -> bool {
    let fps = timeline.metadata.settings.fps;

    match cmd {
        EditCommand::AddClip {
            track_id,
            clip,
            insert_index,
        } => {
            let Some(track) = timeline
                .tracks
                .children
                .iter_mut()
                .find(|t| t.id == track_id && !t.metadata.track.locked)
            else {
                return false;
            };
            let idx = insert_index.unwrap_or(track.children.len()).min(track.children.len());
            track.children.insert(idx, TrackChild::Clip(clip));
            true
        }

        EditCommand::RemoveClip { clip_id, ripple } => {
            let mut found: Option<(String, usize, i64)> = None;
            for track in &timeline.tracks.children {
                if track.metadata.track.locked {
                    continue;
                }
                for (i, child) in track.children.iter().enumerate() {
                    if let TrackChild::Clip(c) = child {
                        if c.id == clip_id {
                            found = Some((track.id.clone(), i, c.source_range.duration.value));
                            break;
                        }
                    }
                }
            }
            let Some((track_id, idx, dur)) = found else {
                return false;
            };
            if let Some(track) = timeline.tracks.children.iter_mut().find(|t| t.id == track_id) {
                if ripple {
                    track.children.remove(idx);
                    // Clean up orphaned adjacent transition
                    if idx < track.children.len() && track.children[idx].is_transition() {
                        track.children.remove(idx);
                    } else if idx > 0 && track.children[idx - 1].is_transition() {
                        track.children.remove(idx - 1);
                    }
                } else {
                    track.children[idx] =
                        TrackChild::Gap(create_gap(format!("gap-{suffix}"), dur, fps));
                }
            }
            if ripple {
                apply_sync_lock_ripple(timeline, &track_id, -dur, fps, suffix);
            }
            true
        }

        EditCommand::SplitClip {
            clip_id,
            at_timeline_frame,
        } => {
            for track in &mut timeline.tracks.children {
                if split_clip_on_track(track, Some(&clip_id), at_timeline_frame, fps, suffix) {
                    return true;
                }
            }
            false
        }

        EditCommand::RazorAll { at_timeline_frame } => {
            let mut changed = false;
            for (i, track) in timeline.tracks.children.iter_mut().enumerate() {
                if split_clip_on_track(
                    track,
                    None,
                    at_timeline_frame,
                    fps,
                    &format!("{suffix}-{i}"),
                ) {
                    changed = true;
                }
            }
            changed
        }

        EditCommand::RippleTrimIn {
            clip_id,
            delta_frames,
        } => {
            let mut source_track_id: Option<String> = None;
            let mut applied_delta = 0i64;
            for track in &mut timeline.tracks.children {
                if track.metadata.track.locked {
                    continue;
                }
                for child in &mut track.children {
                    if let TrackChild::Clip(clip) = child {
                        if clip.id == clip_id {
                            let max_shift = clip.source_range.duration.value - 1;
                            let min_shift = -clip.source_range.start_time.value;
                            let clamped = delta_frames.clamp(min_shift, max_shift);
                            if clamped == 0 {
                                return false;
                            }
                            clip.source_range.start_time.value += clamped;
                            clip.source_range.duration.value -= clamped;
                            source_track_id = Some(track.id.clone());
                            applied_delta = -clamped;
                            break;
                        }
                    }
                }
            }
            if let Some(tid) = source_track_id {
                apply_sync_lock_ripple(timeline, &tid, applied_delta, fps, suffix);
                true
            } else {
                false
            }
        }

        EditCommand::RippleTrimOut {
            clip_id,
            delta_frames,
        } => {
            let mut source_track_id: Option<String> = None;
            let mut applied_delta = 0i64;
            for track in &mut timeline.tracks.children {
                if track.metadata.track.locked {
                    continue;
                }
                for child in &mut track.children {
                    if let TrackChild::Clip(clip) = child {
                        if clip.id == clip_id {
                            let old_dur = clip.source_range.duration.value;
                            let new_dur = (old_dur + delta_frames).max(1);
                            if new_dur == old_dur {
                                return false;
                            }
                            clip.source_range.duration.value = new_dur;
                            source_track_id = Some(track.id.clone());
                            applied_delta = new_dur - old_dur;
                            break;
                        }
                    }
                }
            }
            if let Some(tid) = source_track_id {
                apply_sync_lock_ripple(timeline, &tid, applied_delta, fps, suffix);
                true
            } else {
                false
            }
        }

        EditCommand::RollEdit {
            left_clip_id,
            right_clip_id,
            delta_frames,
        } => {
            if delta_frames == 0 {
                return false;
            }
            for track in &mut timeline.tracks.children {
                if track.metadata.track.locked {
                    continue;
                }
                let l_idx = track
                    .children
                    .iter()
                    .position(|c| matches!(c, TrackChild::Clip(cl) if cl.id == left_clip_id));
                let r_idx = track
                    .children
                    .iter()
                    .position(|c| matches!(c, TrackChild::Clip(cl) if cl.id == right_clip_id));
                if let (Some(li), Some(ri)) = (l_idx, r_idx) {
                    if li < ri {
                        let (left_dur, right_start, right_dur) = match (&track.children[li], &track.children[ri]) {
                            (TrackChild::Clip(l), TrackChild::Clip(r)) => (
                                l.source_range.duration.value,
                                r.source_range.start_time.value,
                                r.source_range.duration.value,
                            ),
                            _ => return false,
                        };
                        let min_d = -(left_dur - 1).min(right_start);
                        let max_d = right_dur - 1;
                        let d = delta_frames.clamp(min_d, max_d);
                        if d == 0 {
                            return false;
                        }
                        if let TrackChild::Clip(l) = &mut track.children[li] {
                            l.source_range.duration.value += d;
                        }
                        if let TrackChild::Clip(r) = &mut track.children[ri] {
                            r.source_range.start_time.value += d;
                            r.source_range.duration.value -= d;
                        }
                        return true;
                    }
                }
            }
            false
        }

        EditCommand::SlipClip {
            clip_id,
            delta_frames,
        } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            let new_start = (clip.source_range.start_time.value + delta_frames).max(0);
            if new_start == clip.source_range.start_time.value {
                return false;
            }
            clip.source_range.start_time.value = new_start;
            true
        }

        EditCommand::RateStretch {
            clip_id,
            new_duration_frames,
        } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            let target_dur = new_duration_frames.max(2);
            let old_dur = clip.source_range.duration.value.max(1);
            let ratio = old_dur as f64 / target_dur as f64;
            clip.source_range.duration.value = target_dur;
            clip.metadata.pro.speed = (clip.metadata.pro.speed * ratio).clamp(0.25, 4.0);
            clip.metadata.pro.has_pro_edits = true;
            true
        }

        EditCommand::UpdateProClip { clip_id, mut pro } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            pro.has_pro_edits = true;
            clip.metadata.pro = pro;
            true
        }

        EditCommand::UpdateSimpleMacro { clip_id, simple } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            // Dual-Mode invariant: updating Simple macros NEVER mutates or destroys `clip.metadata.pro`.
            clip.metadata.simple = simple;
            true
        }

        EditCommand::ResetProEdits { clip_id } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            clip.metadata.pro = ProClipMetadata::default();
            true
        }

        EditCommand::SetKeyframe {
            clip_id,
            channel,
            keyframe,
        } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            let slot = match channel {
                KeyframeChannel::PositionX => &mut clip.metadata.pro.keyframes.position_x,
                KeyframeChannel::PositionY => &mut clip.metadata.pro.keyframes.position_y,
                KeyframeChannel::ScaleX => &mut clip.metadata.pro.keyframes.scale_x,
                KeyframeChannel::ScaleY => &mut clip.metadata.pro.keyframes.scale_y,
                KeyframeChannel::Rotation => &mut clip.metadata.pro.keyframes.rotation,
                KeyframeChannel::Opacity => &mut clip.metadata.pro.keyframes.opacity,
                KeyframeChannel::Volume => &mut clip.metadata.pro.keyframes.volume,
            };
            let list = slot.get_or_insert_with(Vec::new);
            if let Some(existing) = list.iter_mut().find(|k| k.id == keyframe.id || k.time.value == keyframe.time.value) {
                *existing = keyframe;
            } else {
                list.push(keyframe);
                list.sort_by_key(|k| k.time.value);
            }
            clip.metadata.pro.has_pro_edits = true;
            true
        }

        EditCommand::RemoveKeyframe {
            clip_id,
            channel,
            keyframe_id,
        } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            let slot = match channel {
                KeyframeChannel::PositionX => &mut clip.metadata.pro.keyframes.position_x,
                KeyframeChannel::PositionY => &mut clip.metadata.pro.keyframes.position_y,
                KeyframeChannel::ScaleX => &mut clip.metadata.pro.keyframes.scale_x,
                KeyframeChannel::ScaleY => &mut clip.metadata.pro.keyframes.scale_y,
                KeyframeChannel::Rotation => &mut clip.metadata.pro.keyframes.rotation,
                KeyframeChannel::Opacity => &mut clip.metadata.pro.keyframes.opacity,
                KeyframeChannel::Volume => &mut clip.metadata.pro.keyframes.volume,
            };
            let Some(list) = slot else {
                return false;
            };
            let before = list.len();
            list.retain(|k| k.id != keyframe_id);
            list.len() != before
        }

        EditCommand::AddPresetToStack { clip_id, preset } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            if let Some(bundled) = &preset.bundled_stack {
                for (i, item) in bundled.iter().enumerate() {
                    let mut cloned = item.clone();
                    cloned.id = format!("{}-{}-{}", item.id, suffix, i);
                    clip.metadata.preset_stack.push(cloned);
                }
            } else {
                clip.metadata
                    .preset_stack
                    .push(create_preset_stack_item_from_def(&preset, suffix));
            }
            true
        }

        EditCommand::UpdatePresetStackItem {
            clip_id,
            item_id,
            enabled,
            intensity,
            blend_mode,
            params,
        } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            let Some(item) = clip
                .metadata
                .preset_stack
                .iter_mut()
                .find(|it| it.id == item_id)
            else {
                return false;
            };
            if let Some(en) = enabled {
                item.enabled = en;
            }
            if let Some(int) = intensity {
                item.intensity = int.clamp(0.0, 100.0);
            }
            if let Some(bm) = blend_mode {
                item.blend_mode = bm;
            }
            if let Some(p) = params {
                item.params = p;
            }
            true
        }

        EditCommand::SetPresetKeyframe {
            clip_id,
            item_id,
            param_key,
            keyframe,
        } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            let Some(item) = clip
                .metadata
                .preset_stack
                .iter_mut()
                .find(|it| it.id == item_id)
            else {
                return false;
            };
            let map = item.keyframes.get_or_insert_with(BTreeMap::new);
            let list = map.entry(param_key).or_default();
            if let Some(ex) = list.iter_mut().find(|k| k.id == keyframe.id || k.time.value == keyframe.time.value) {
                *ex = keyframe;
            } else {
                list.push(keyframe);
                list.sort_by_key(|k| k.time.value);
            }
            true
        }

        EditCommand::RemovePresetStackItem { clip_id, item_id } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            let before = clip.metadata.preset_stack.len();
            clip.metadata.preset_stack.retain(|it| it.id != item_id);
            clip.metadata.preset_stack.len() != before
        }

        EditCommand::ReorderPresetStack {
            clip_id,
            from_index,
            to_index,
        } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            let len = clip.metadata.preset_stack.len();
            if from_index >= len || to_index >= len || from_index == to_index {
                return false;
            }
            let item = clip.metadata.preset_stack.remove(from_index);
            clip.metadata.preset_stack.insert(to_index, item);
            true
        }

        EditCommand::AddAdjustmentLayer {
            name,
            start_frame,
            duration_frames,
            initial_preset,
        } => {
            let target_idx = timeline
                .tracks
                .children
                .iter()
                .position(|t| {
                    t.kind == TrackKind::Video
                        && t.metadata.track.code == "V2"
                        && !t.metadata.track.locked
                })
                .or_else(|| {
                    timeline
                        .tracks
                        .children
                        .iter()
                        .position(|t| t.kind == TrackKind::Video && !t.metadata.track.locked)
                });
            let Some(idx) = target_idx else {
                return false;
            };
            let track = &mut timeline.tracks.children[idx];
            let current_len: i64 = track
                .children
                .iter()
                .filter(|c| !c.is_transition())
                .map(|c| c.duration(fps).value)
                .sum();
            let gap_needed = start_frame.max(0) - current_len;
            if gap_needed > 0 {
                track.children.push(TrackChild::Gap(create_gap(
                    format!("adj-gap-{suffix}"),
                    gap_needed,
                    fps,
                )));
            }
            let stack: Vec<PresetStackItem> = initial_preset
                .as_ref()
                .map(|p| vec![create_preset_stack_item_from_def(p, suffix)])
                .unwrap_or_default();

            let mut params = BTreeMap::new();
            params.insert("adjustmentLayer".into(), json!(true));

            let adj_clip = OtioClip {
                schema: "Clip.2".to_string(),
                id: format!("adj-layer-{suffix}"),
                name,
                source_range: TimeRange::new(
                    RationalTime::zero(fps),
                    RationalTime::new(duration_frames.max(1), fps),
                ),
                media_reference: MediaReference::Generator {
                    generator_kind: "AdjustmentLayer".to_string(),
                    parameters: params,
                    available_range: Some(TimeRange::new(
                        RationalTime::zero(fps),
                        RationalTime::new(duration_frames.max(1), fps),
                    )),
                    metadata: BTreeMap::new(),
                },
                enabled: true,
                effects: Vec::new(),
                markers: Vec::new(),
                metadata: crate::otio_model::ClipMetadata {
                    pro: ProClipMetadata::default(),
                    simple: SimpleClipModifiers::default(),
                    preset_stack: stack,
                    is_adjustment_layer: Some(true),
                    extra: BTreeMap::new(),
                },
            };
            track.children.push(TrackChild::Clip(adj_clip));
            true
        }

        EditCommand::ApplyTransitionPreset {
            track_id,
            after_clip_id,
            transition_type,
            duration_frames,
        } => {
            let Some(track) = timeline
                .tracks
                .children
                .iter_mut()
                .find(|t| t.id == track_id && !t.metadata.track.locked)
            else {
                return false;
            };
            let Some(clip_idx) = track
                .children
                .iter()
                .position(|c| matches!(c, TrackChild::Clip(cl) if cl.id == after_clip_id))
            else {
                return false;
            };
            let left_dur = match &track.children[clip_idx] {
                TrackChild::Clip(c) => c.source_range.duration.value,
                _ => return false,
            };
            // Replace existing transition if present right after clip_idx
            let existing_tr = clip_idx + 1 < track.children.len()
                && track.children[clip_idx + 1].is_transition();
            let right_idx = if existing_tr { clip_idx + 2 } else { clip_idx + 1 };
            let right_dur = match track.children.get(right_idx) {
                Some(TrackChild::Clip(c)) => c.source_range.duration.value,
                _ => return false,
            };

            // Auto-fit clamp so transitions never exceed half of either neighboring clip
            let max_half = (left_dur / 2).min(right_dur / 2).max(1);
            let half = (duration_frames / 2).max(1).min(max_half);

            let tr = OtioTransition {
                schema: "Transition.1".to_string(),
                id: format!("tr-{suffix}"),
                name: format!("{transition_type:?}"),
                transition_type,
                in_offset: RationalTime::new(half, fps),
                out_offset: RationalTime::new(half, fps),
                metadata: BTreeMap::new(),
            };
            if existing_tr {
                track.children[clip_idx + 1] = TrackChild::Transition(tr);
            } else {
                track.children.insert(clip_idx + 1, TrackChild::Transition(tr));
            }
            true
        }

        EditCommand::UpdateTransitionDuration {
            transition_id,
            duration_frames,
        } => {
            for track in &mut timeline.tracks.children {
                if track.metadata.track.locked {
                    continue;
                }
                for child in &mut track.children {
                    if let TrackChild::Transition(tr) = child {
                        if tr.id == transition_id {
                            let half = (duration_frames / 2).max(1);
                            tr.in_offset = RationalTime::new(half, fps);
                            tr.out_offset = RationalTime::new(half, fps);
                            return true;
                        }
                    }
                }
            }
            false
        }

        EditCommand::RemoveTransition { transition_id } => {
            for track in &mut timeline.tracks.children {
                if track.metadata.track.locked {
                    continue;
                }
                let before = track.children.len();
                track
                    .children
                    .retain(|c| !matches!(c, TrackChild::Transition(tr) if tr.id == transition_id));
                if track.children.len() != before {
                    return true;
                }
            }
            false
        }

        EditCommand::SetSpeedRamp { clip_id, speed_ramp } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            clip.metadata.pro.speed_ramp = speed_ramp;
            clip.metadata.pro.has_pro_edits = true;
            true
        }

        EditCommand::UpdateClipMask { clip_id, mask } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            clip.metadata.pro.mask = mask;
            clip.metadata.pro.has_pro_edits = true;
            true
        }

        EditCommand::AddWatermarkRemoval { clip_id, region } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            clip.metadata
                .pro
                .watermark_removals
                .push(clamp_watermark_region(region));
            clip.metadata.pro.has_pro_edits = true;
            true
        }

        EditCommand::UpdateWatermarkRemoval {
            clip_id,
            region_id,
            region,
        } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            let Some(existing) = clip
                .metadata
                .pro
                .watermark_removals
                .iter_mut()
                .find(|r| r.id == region_id)
            else {
                return false;
            };
            *existing = clamp_watermark_region(region);
            true
        }

        EditCommand::RemoveWatermarkRemoval { clip_id, region_id } => {
            let Some(clip) = find_clip_mut(timeline, &clip_id) else {
                return false;
            };
            let before = clip.metadata.pro.watermark_removals.len();
            clip.metadata
                .pro
                .watermark_removals
                .retain(|r| r.id != region_id);
            clip.metadata.pro.watermark_removals.len() != before
        }

        EditCommand::AddMarker { marker } => {
            timeline.metadata.markers.push(marker);
            true
        }

        EditCommand::RemoveMarker { marker_id } => {
            let before = timeline.metadata.markers.len();
            timeline.metadata.markers.retain(|m| m.id != marker_id);
            timeline.metadata.markers.len() != before
        }

        EditCommand::AddCaptionBlock { segment } => {
            timeline.metadata.transcript.push(segment);
            timeline
                .metadata
                .transcript
                .sort_by_key(|s| s.start.value);
            true
        }

        EditCommand::UpdateTranscriptSegment {
            segment_id,
            text,
            start,
            end,
        } => {
            let Some(seg) = timeline
                .metadata
                .transcript
                .iter_mut()
                .find(|s| s.id == segment_id)
            else {
                return false;
            };
            seg.text = text;
            if let Some(s) = start {
                seg.start = s;
            }
            if let Some(e) = end {
                seg.end = e;
            }
            true
        }

        EditCommand::DeleteCaptionBlock { segment_id } => {
            let before = timeline.metadata.transcript.len();
            timeline.metadata.transcript.retain(|s| s.id != segment_id);
            timeline.metadata.transcript.len() != before
        }

        EditCommand::UpdateTrackHeader { track_id, header } => {
            let Some(track) = timeline
                .tracks
                .children
                .iter_mut()
                .find(|t| t.id == track_id)
            else {
                return false;
            };
            track.metadata.track = header;
            true
        }

        EditCommand::UpdateSettings { settings } => {
            timeline.metadata.settings = settings;
            true
        }

        EditCommand::SetShortcutProfile { profile } => {
            timeline.metadata.shortcut_profile = Some(profile);
            true
        }
    }
}
