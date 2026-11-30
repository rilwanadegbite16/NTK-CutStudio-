//! Deterministic Undo/Redo Command Stack in Rust (`nle-core`).
//! Mirrors `src/core/commandStore.ts` with exact integer RationalTime mutations
//! and implicit sync-lock protection across tracks during ripple edits.

use crate::otio_model::{OtioClip, OtioGap, OtioTimeline, TrackChild};
use crate::rational_time::{RationalTime, TimeRange};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CommandError {
    #[error("track not found: {0}")]
    TrackNotFound(String),
    #[error("clip not found: {0}")]
    ClipNotFound(String),
    #[error("invalid split point at frame {0}")]
    InvalidSplit(i64),
}

#[derive(Debug, Clone)]
pub enum EditCommand {
    SplitClip {
        track_id: String,
        clip_id: String,
        split_frame: i64,
    },
    RippleTrimOut {
        track_id: String,
        clip_id: String,
        delta_frames: i64,
        enforce_sync_lock: bool,
    },
    SlipClip {
        track_id: String,
        clip_id: String,
        delta_frames: i64,
    },
}

pub struct CommandStore {
    present: OtioTimeline,
    undo_stack: Vec<OtioTimeline>,
    redo_stack: Vec<OtioTimeline>,
    max_history: usize,
}

impl CommandStore {
    pub fn new(initial: OtioTimeline, max_history: usize) -> Self {
        Self {
            present: initial,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            max_history,
        }
    }

    pub fn state(&self) -> &OtioTimeline {
        &self.present
    }

    pub fn apply(&mut self, cmd: EditCommand) -> Result<(), CommandError> {
        let mut next = self.present.clone();
        let fps = next.global_start_time.rate;

        match cmd {
            EditCommand::SplitClip {
                track_id,
                clip_id,
                split_frame,
            } => {
                let track = next
                    .tracks
                    .children
                    .iter_mut()
                    .find(|t| t.id == track_id)
                    .ok_or_else(|| CommandError::TrackNotFound(track_id))?;

                let mut cursor = 0i64;
                let mut hit: Option<(usize, i64)> = None;
                for (i, child) in track.children.iter().enumerate() {
                    match child {
                        TrackChild::Clip(c) => {
                            let dur = c.source_range.duration.value;
                            if c.id == clip_id {
                                hit = Some((i, cursor));
                                break;
                            }
                            cursor += dur;
                        }
                        TrackChild::Gap(g) => cursor += g.source_range.duration.value,
                        TrackChild::Transition(_) | TrackChild::NestedStack(_) => {}
                    }
                }
                let (idx, start) = hit.ok_or_else(|| CommandError::ClipNotFound(clip_id))?;
                let local = split_frame - start;

                if let TrackChild::Clip(orig) = &mut track.children[idx] {
                    let dur = orig.source_range.duration.value;
                    if local <= 1 || local >= dur - 1 {
                        return Err(CommandError::InvalidSplit(split_frame));
                    }
                    let mut right: OtioClip = orig.clone();
                    right.id = format!("{}-split", orig.id);
                    right.name = format!("{} (2)", orig.name);
                    let src_start = orig.source_range.start_time.value;
                    orig.source_range = TimeRange::new(
                        RationalTime::new(src_start, fps),
                        RationalTime::new(local, fps),
                    );
                    right.source_range = TimeRange::new(
                        RationalTime::new(src_start + local, fps),
                        RationalTime::new(dur - local, fps),
                    );
                    track.children.insert(idx + 1, TrackChild::Clip(right));
                }
            }

            EditCommand::RippleTrimOut {
                track_id,
                clip_id,
                delta_frames,
                enforce_sync_lock,
            } => {
                let mut applied_delta = 0i64;
                {
                    let track = next
                        .tracks
                        .children
                        .iter_mut()
                        .find(|t| t.id == track_id)
                        .ok_or_else(|| CommandError::TrackNotFound(track_id.clone()))?;

                    let clip = track
                        .children
                        .iter_mut()
                        .find_map(|c| match c {
                            TrackChild::Clip(cl) if cl.id == clip_id => Some(cl),
                            _ => None,
                        })
                        .ok_or_else(|| CommandError::ClipNotFound(clip_id))?;

                    let old_dur = clip.source_range.duration.value;
                    let next_range = clip.source_range.trimmed(
                        0,
                        delta_frames,
                        Some(clip.media_reference.available_range),
                        5,
                    );
                    applied_delta = next_range.duration.value - old_dur;
                    clip.source_range = next_range;
                }

                if enforce_sync_lock && applied_delta > 0 {
                    for track in next.tracks.children.iter_mut() {
                        if track.id == track_id {
                            continue;
                        }
                        track.children.insert(
                            0,
                            TrackChild::Gap(OtioGap {
                                schema: "Gap.1".to_string(),
                                id: "sync-gap".to_string(),
                                name: "Sync Gap".to_string(),
                                source_range: TimeRange::new(
                                    RationalTime::zero(fps),
                                    RationalTime::new(applied_delta, fps),
                                ),
                            }),
                        );
                    }
                }
            }

            EditCommand::SlipClip {
                track_id,
                clip_id,
                delta_frames,
            } => {
                let track = next
                    .tracks
                    .children
                    .iter_mut()
                    .find(|t| t.id == track_id)
                    .ok_or_else(|| CommandError::TrackNotFound(track_id))?;
                let clip = track
                    .children
                    .iter_mut()
                    .find_map(|c| match c {
                        TrackChild::Clip(cl) if cl.id == clip_id => Some(cl),
                        _ => None,
                    })
                    .ok_or_else(|| CommandError::ClipNotFound(clip_id))?;

                let avail = clip.media_reference.available_range;
                let max_start =
                    avail.start_time.value + avail.duration.value - clip.source_range.duration.value;
                let next_start = (clip.source_range.start_time.value + delta_frames)
                    .clamp(avail.start_time.value, max_start);
                clip.source_range = TimeRange::new(
                    RationalTime::new(next_start, fps),
                    clip.source_range.duration,
                );
            }
        }

        self.undo_stack.push(std::mem::replace(&mut self.present, next));
        if self.undo_stack.len() > self.max_history {
            self.undo_stack.remove(0);
        }
        self.redo_stack.clear();
        Ok(())
    }

    pub fn undo(&mut self) -> bool {
        if let Some(prev) = self.undo_stack.pop() {
            let cur = std::mem::replace(&mut self.present, prev);
            self.redo_stack.push(cur);
            true
        } else {
            false
        }
    }

    pub fn redo(&mut self) -> bool {
        if let Some(next_state) = self.redo_stack.pop() {
            let cur = std::mem::replace(&mut self.present, next_state);
            self.undo_stack.push(cur);
            true
        } else {
            false
        }
    }
}
