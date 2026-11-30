//! OpenTimelineIO-compatible canonical timeline tree for Rust native builds.
//! Deserializes `.otio` JSON exported directly from the CutCraft Web/PWA app with zero conversion.

use crate::rational_time::{RationalTime, TimeRange};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum TrackKind {
    Video,
    Audio,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProClipMetadata {
    pub has_pro_edits: bool,
    pub speed: f64,
    pub exposure: f64,
    pub contrast: f64,
    pub saturation: f64,
    pub glow: f64,
    pub volume: f64,
    pub routing_bus: String,
}

impl Default for ProClipMetadata {
    fn default() -> Self {
        Self {
            has_pro_edits: false,
            speed: 1.0,
            exposure: 0.0,
            contrast: 1.0,
            saturation: 1.0,
            glow: 0.0,
            volume: 1.0,
            routing_bus: "Main Out".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SimpleClipModifiers {
    pub volume_offset: f64,
    pub glow_offset: f64,
    pub speed_multiplier: f64,
    pub auto_duck_override: Option<bool>,
    pub style_preset: Option<String>,
}

impl Default for SimpleClipModifiers {
    fn default() -> Self {
        Self {
            volume_offset: 0.0,
            glow_offset: 0.0,
            speed_multiplier: 1.0,
            auto_duck_override: None,
            style_preset: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaReference {
    #[serde(rename = "OTIO_SCHEMA")]
    pub schema: String,
    pub id: String,
    pub name: String,
    pub target_url: String,
    pub proxy_url: Option<String>,
    pub available_range: TimeRange,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OtioClip {
    #[serde(rename = "OTIO_SCHEMA")]
    pub schema: String,
    pub id: String,
    pub name: String,
    pub media_reference: MediaReference,
    pub source_range: TimeRange,
    pub enabled: bool,
    #[serde(default)]
    pub metadata: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OtioGap {
    #[serde(rename = "OTIO_SCHEMA")]
    pub schema: String,
    pub id: String,
    pub name: String,
    pub source_range: TimeRange,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OtioTransition {
    #[serde(rename = "OTIO_SCHEMA")]
    pub schema: String,
    pub id: String,
    pub name: String,
    pub transition_type: String,
    pub in_offset: RationalTime,
    pub out_offset: RationalTime,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum TrackChild {
    Clip(OtioClip),
    Gap(OtioGap),
    Transition(OtioTransition),
    NestedStack(OtioStack),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OtioTrack {
    #[serde(rename = "OTIO_SCHEMA")]
    pub schema: String,
    pub id: String,
    pub name: String,
    pub kind: TrackKind,
    pub children: Vec<TrackChild>,
    pub enabled: bool,
    #[serde(default)]
    pub metadata: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OtioStack {
    #[serde(rename = "OTIO_SCHEMA")]
    pub schema: String,
    pub id: String,
    pub name: String,
    pub children: Vec<OtioTrack>,
    #[serde(default)]
    pub metadata: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OtioTimeline {
    #[serde(rename = "OTIO_SCHEMA")]
    pub schema: String,
    pub id: String,
    pub name: String,
    pub global_start_time: RationalTime,
    pub tracks: OtioStack,
    #[serde(default)]
    pub metadata: BTreeMap<String, Value>,
}
