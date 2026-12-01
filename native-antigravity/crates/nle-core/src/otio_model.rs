//! Canonical OpenTimelineIO (OTIO) schema & Dual-Mode frame evaluator.
//! 100% JSON wire-compatible with `src/core/otioSchema.ts`.

use crate::preset_registry::{
    evaluate_preset_stack, EvaluatedPresetStackOutput, PresetDefinition, PresetStackItem,
    RichTransitionType, ShortcutProfileId,
};
use crate::rational_time::{RationalTime, TimeRange};
use crate::speed_ramp::{map_timeline_frame_to_source_frame, SpeedRampConfig};
use crate::watermark_removal::WatermarkRemovalRegion;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum OtioError {
    #[error("invalid OTIO JSON: {0}")]
    InvalidJson(#[from] serde_json::Error),
    #[error("invalid OTIO root schema '{0}' (expected \"Timeline.1\")")]
    InvalidRootSchema(String),
}

fn default_timeline_schema() -> String {
    "Timeline.1".to_string()
}
fn default_stack_schema() -> String {
    "Stack.1".to_string()
}
fn default_track_schema() -> String {
    "Track.1".to_string()
}
fn default_clip_schema() -> String {
    "Clip.2".to_string()
}
fn default_gap_schema() -> String {
    "Gap.1".to_string()
}
fn default_transition_schema() -> String {
    "Transition.1".to_string()
}
fn default_marker_schema() -> String {
    "Marker.2".to_string()
}
fn default_effect_schema() -> String {
    "Effect.1".to_string()
}
fn default_true() -> bool {
    true
}
fn default_one() -> f64 {
    1.0
}
fn default_anchor() -> f64 {
    0.5
}
fn default_rgb_zero() -> [f64; 3] {
    [0.0, 0.0, 0.0]
}
fn default_rgb_one() -> [f64; 3] {
    [1.0, 1.0, 1.0]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TrackKind {
    Video,
    Audio,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum RoutingBus {
    Dialogue,
    Music,
    #[serde(rename = "SFX")]
    Sfx,
    Master,
}

impl Default for RoutingBus {
    fn default() -> Self {
        Self::Master
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EasingMode {
    Linear,
    EaseIn,
    EaseOut,
    EaseInOut,
    Bezier,
}

impl Default for EasingMode {
    fn default() -> Self {
        Self::EaseInOut
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Keyframe {
    pub id: String,
    pub time: RationalTime,
    pub value: f64,
    #[serde(default)]
    pub easing: EasingMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handles: Option<[f64; 4]>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipTransform {
    #[serde(default)]
    pub position_x: f64,
    #[serde(default)]
    pub position_y: f64,
    #[serde(default = "default_one")]
    pub scale_x: f64,
    #[serde(default = "default_one")]
    pub scale_y: f64,
    #[serde(default)]
    pub rotation: f64,
    #[serde(default = "default_anchor")]
    pub anchor_x: f64,
    #[serde(default = "default_anchor")]
    pub anchor_y: f64,
    #[serde(default = "default_one")]
    pub opacity: f64,
}

impl Default for ClipTransform {
    fn default() -> Self {
        Self {
            position_x: 0.0,
            position_y: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotation: 0.0,
            anchor_x: 0.5,
            anchor_y: 0.5,
            opacity: 1.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipColorGrade {
    #[serde(default)]
    pub exposure: f64,
    #[serde(default = "default_one")]
    pub contrast: f64,
    #[serde(default = "default_one")]
    pub saturation: f64,
    #[serde(default)]
    pub temperature: f64,
    #[serde(default)]
    pub tint: f64,
    #[serde(default)]
    pub glow: f64,
    #[serde(default = "default_rgb_zero")]
    pub lift: [f64; 3],
    #[serde(default = "default_rgb_one")]
    pub gamma: [f64; 3],
    #[serde(default = "default_rgb_one")]
    pub gain: [f64; 3],
    #[serde(default)]
    pub ai_auto_enhance: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lut_name: Option<String>,
}

impl Default for ClipColorGrade {
    fn default() -> Self {
        Self {
            exposure: 0.0,
            contrast: 1.0,
            saturation: 1.0,
            temperature: 0.0,
            tint: 0.0,
            glow: 0.0,
            lift: [0.0, 0.0, 0.0],
            gamma: [1.0, 1.0, 1.0],
            gain: [1.0, 1.0, 1.0],
            ai_auto_enhance: false,
            lut_name: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipAudioSettings {
    #[serde(default = "default_one")]
    pub volume: f64,
    #[serde(default)]
    pub pan: f64,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub eq_low_db: f64,
    #[serde(default)]
    pub eq_mid_db: f64,
    #[serde(default)]
    pub eq_high_db: f64,
    #[serde(default)]
    pub high_pass_hz: f64,
    #[serde(default = "default_comp_thresh")]
    pub compressor_threshold_db: f64,
    #[serde(default = "default_comp_ratio")]
    pub compressor_ratio: f64,
    #[serde(default)]
    pub noise_reduction: f64,
    #[serde(default)]
    pub auto_duck: bool,
    #[serde(default)]
    pub bus: RoutingBus,
}

fn default_comp_thresh() -> f64 {
    -18.0
}
fn default_comp_ratio() -> f64 {
    2.5
}

impl Default for ClipAudioSettings {
    fn default() -> Self {
        Self {
            volume: 1.0,
            pan: 0.0,
            muted: false,
            eq_low_db: 0.0,
            eq_mid_db: 0.0,
            eq_high_db: 0.0,
            high_pass_hz: 0.0,
            compressor_threshold_db: -18.0,
            compressor_ratio: 2.5,
            noise_reduction: 0.0,
            auto_duck: false,
            bus: RoutingBus::Master,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ClipMaskShape {
    None,
    Circle,
    Rectangle,
    Linear,
}

impl Default for ClipMaskShape {
    fn default() -> Self {
        Self::None
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipMaskSettings {
    #[serde(default)]
    pub shape: ClipMaskShape,
    #[serde(default = "default_anchor")]
    pub center_x: f64,
    #[serde(default = "default_anchor")]
    pub center_y: f64,
    #[serde(default = "default_mask_dim")]
    pub width: f64,
    #[serde(default = "default_mask_dim")]
    pub height: f64,
    #[serde(default)]
    pub rotation: f64,
    #[serde(default = "default_feather")]
    pub feather: f64,
    #[serde(default)]
    pub invert: bool,
}

fn default_mask_dim() -> f64 {
    0.5
}
fn default_feather() -> f64 {
    0.2
}

impl Default for ClipMaskSettings {
    fn default() -> Self {
        Self {
            shape: ClipMaskShape::None,
            center_x: 0.5,
            center_y: 0.5,
            width: 0.5,
            height: 0.5,
            rotation: 0.0,
            feather: 0.2,
            invert: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextOverlayStyle {
    pub text: String,
    #[serde(default = "default_font_size")]
    pub font_size: f64,
    #[serde(default = "default_white")]
    pub color: String,
    #[serde(default = "default_bg")]
    pub background_color: String,
    #[serde(default = "default_pos_y")]
    pub position_y: f64,
}

fn default_font_size() -> f64 {
    44.0
}
fn default_white() -> String {
    "#ffffff".to_string()
}
fn default_bg() -> String {
    "rgba(0,0,0,0.6)".to_string()
}
fn default_pos_y() -> f64 {
    0.82
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyframeChannels {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position_x: Option<Vec<Keyframe>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position_y: Option<Vec<Keyframe>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scale_x: Option<Vec<Keyframe>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scale_y: Option<Vec<Keyframe>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotation: Option<Vec<Keyframe>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opacity: Option<Vec<Keyframe>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volume: Option<Vec<Keyframe>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProClipMetadata {
    #[serde(default)]
    pub transform: ClipTransform,
    #[serde(default)]
    pub color: ClipColorGrade,
    #[serde(default)]
    pub audio: ClipAudioSettings,
    #[serde(default = "default_one")]
    pub speed: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speed_ramp: Option<SpeedRampConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mask: Option<ClipMaskSettings>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub watermark_removals: Vec<WatermarkRemovalRegion>,
    #[serde(default)]
    pub keyframes: KeyframeChannels,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_overlay: Option<TextOverlayStyle>,
    #[serde(default)]
    pub has_pro_edits: bool,
}

impl Default for ProClipMetadata {
    fn default() -> Self {
        Self {
            transform: ClipTransform::default(),
            color: ClipColorGrade::default(),
            audio: ClipAudioSettings::default(),
            speed: 1.0,
            speed_ramp: None,
            mask: None,
            watermark_removals: Vec::new(),
            keyframes: KeyframeChannels::default(),
            text_overlay: None,
            has_pro_edits: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimpleClipModifiers {
    #[serde(default)]
    pub volume_offset: f64,
    #[serde(default)]
    pub glow_offset: f64,
    #[serde(default = "default_one")]
    pub speed_multiplier: f64,
    #[serde(default)]
    pub style_preset: Option<String>,
    #[serde(default)]
    pub auto_duck_override: Option<bool>,
}

impl Default for SimpleClipModifiers {
    fn default() -> Self {
        Self {
            volume_offset: 0.0,
            glow_offset: 0.0,
            speed_multiplier: 1.0,
            style_preset: None,
            auto_duck_override: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "OTIO_SCHEMA")]
pub enum MediaReference {
    #[serde(rename = "ExternalReference.1")]
    External {
        target_url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        available_range: Option<TimeRange>,
        #[serde(default)]
        metadata: BTreeMap<String, Value>,
    },
    #[serde(rename = "GeneratorReference.1")]
    Generator {
        generator_kind: String,
        #[serde(default)]
        parameters: BTreeMap<String, Value>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        available_range: Option<TimeRange>,
        #[serde(default)]
        metadata: BTreeMap<String, Value>,
    },
    #[serde(rename = "MissingReference.1")]
    Missing {
        #[serde(default)]
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        available_range: Option<TimeRange>,
        #[serde(default)]
        metadata: BTreeMap<String, Value>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OtioEffect {
    #[serde(rename = "OTIO_SCHEMA", default = "default_effect_schema")]
    pub schema: String,
    pub id: String,
    pub name: String,
    pub effect_name: String,
    #[serde(default)]
    pub metadata: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OtioMarker {
    #[serde(rename = "OTIO_SCHEMA", default = "default_marker_schema")]
    pub schema: String,
    pub id: String,
    pub name: String,
    pub color: String,
    pub marked_range: TimeRange,
    #[serde(default)]
    pub metadata: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ClipMetadata {
    #[serde(rename = "cutcraft.pro", default)]
    pub pro: ProClipMetadata,
    #[serde(rename = "cutcraft.simple", default)]
    pub simple: SimpleClipModifiers,
    #[serde(rename = "ntkcutstudio.presetStack", default, skip_serializing_if = "Vec::is_empty")]
    pub preset_stack: Vec<PresetStackItem>,
    #[serde(rename = "ntkcutstudio.isAdjustmentLayer", default, skip_serializing_if = "Option::is_none")]
    pub is_adjustment_layer: Option<bool>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OtioClip {
    #[serde(rename = "OTIO_SCHEMA", default = "default_clip_schema")]
    pub schema: String,
    pub id: String,
    pub name: String,
    pub source_range: TimeRange,
    pub media_reference: MediaReference,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub effects: Vec<OtioEffect>,
    #[serde(default)]
    pub markers: Vec<OtioMarker>,
    #[serde(default)]
    pub metadata: ClipMetadata,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OtioGap {
    #[serde(rename = "OTIO_SCHEMA", default = "default_gap_schema")]
    pub schema: String,
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub source_range: TimeRange,
    #[serde(default)]
    pub effects: Vec<OtioEffect>,
    #[serde(default)]
    pub markers: Vec<OtioMarker>,
    #[serde(default)]
    pub metadata: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OtioTransition {
    #[serde(rename = "OTIO_SCHEMA", default = "default_transition_schema")]
    pub schema: String,
    pub id: String,
    pub name: String,
    pub transition_type: RichTransitionType,
    pub in_offset: RationalTime,
    pub out_offset: RationalTime,
    #[serde(default)]
    pub metadata: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum TrackChild {
    Clip(OtioClip),
    Gap(OtioGap),
    Transition(OtioTransition),
    NestedStack(Box<OtioStack>),
}

impl TrackChild {
    pub fn is_transition(&self) -> bool {
        matches!(self, TrackChild::Transition(_))
    }

    pub fn duration(&self, fps: f64) -> RationalTime {
        match self {
            TrackChild::Clip(c) => c.source_range.duration.clone(),
            TrackChild::Gap(g) => g.source_range.duration.clone(),
            TrackChild::Transition(_) => RationalTime::zero(fps),
            TrackChild::NestedStack(s) => s
                .source_range
                .as_ref()
                .map(|r| r.duration.clone())
                .unwrap_or_else(|| RationalTime::zero(fps)),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackHeaderState {
    pub code: String,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub solo: bool,
    #[serde(default = "default_true")]
    pub sync_locked: bool,
    #[serde(default)]
    pub target_patched: bool,
    #[serde(default = "default_one")]
    pub volume: f64,
    #[serde(default)]
    pub pan: f64,
}

impl Default for TrackHeaderState {
    fn default() -> Self {
        Self {
            code: "V1".to_string(),
            locked: false,
            muted: false,
            solo: false,
            sync_locked: true,
            target_patched: false,
            volume: 1.0,
            pan: 0.0,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TrackMetadata {
    #[serde(rename = "cutcraft.track", default)]
    pub track: TrackHeaderState,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OtioTrack {
    #[serde(rename = "OTIO_SCHEMA", default = "default_track_schema")]
    pub schema: String,
    pub id: String,
    pub name: String,
    pub kind: TrackKind,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub children: Vec<TrackChild>,
    #[serde(default)]
    pub effects: Vec<OtioEffect>,
    #[serde(default)]
    pub markers: Vec<OtioMarker>,
    #[serde(default)]
    pub metadata: TrackMetadata,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OtioStack {
    #[serde(rename = "OTIO_SCHEMA", default = "default_stack_schema")]
    pub schema: String,
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_range: Option<TimeRange>,
    #[serde(default)]
    pub children: Vec<OtioTrack>,
    #[serde(default)]
    pub effects: Vec<OtioEffect>,
    #[serde(default)]
    pub markers: Vec<OtioMarker>,
    #[serde(default)]
    pub metadata: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSettings {
    #[serde(default = "default_fps")]
    pub fps: f64,
    #[serde(default = "default_width")]
    pub width: u32,
    #[serde(default = "default_height")]
    pub height: u32,
    #[serde(default = "default_aspect")]
    pub aspect_ratio: String,
    #[serde(default = "default_preview_res")]
    pub preview_resolution: String,
    #[serde(default)]
    pub use_proxies: bool,
    #[serde(default = "default_true")]
    pub snap_enabled: bool,
    #[serde(default = "default_true")]
    pub link_selection: bool,
    #[serde(default = "default_one")]
    pub master_volume: f64,
    #[serde(default)]
    pub master_muted: bool,
}

fn default_fps() -> f64 {
    30.0
}
fn default_width() -> u32 {
    1920
}
fn default_height() -> u32 {
    1080
}
fn default_aspect() -> String {
    "16:9".to_string()
}
fn default_preview_res() -> String {
    "1/2".to_string()
}

impl Default for ProjectSettings {
    fn default() -> Self {
        Self {
            fps: 30.0,
            width: 1920,
            height: 1080,
            aspect_ratio: "16:9".to_string(),
            preview_resolution: "1/2".to_string(),
            use_proxies: false,
            snap_enabled: true,
            link_selection: true,
            master_volume: 1.0,
            master_muted: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptSegment {
    pub id: String,
    pub speaker: String,
    pub text: String,
    pub start: RationalTime,
    pub end: RationalTime,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clip_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TimelineMetadata {
    #[serde(rename = "cutcraft.settings", default)]
    pub settings: ProjectSettings,
    #[serde(rename = "cutcraft.mediaBin", default)]
    pub media_bin: Vec<Value>,
    #[serde(rename = "cutcraft.transcript", default)]
    pub transcript: Vec<TranscriptSegment>,
    #[serde(rename = "cutcraft.markers", default)]
    pub markers: Vec<OtioMarker>,
    #[serde(rename = "ntkcutstudio.customPresets", default, skip_serializing_if = "Vec::is_empty")]
    pub custom_presets: Vec<PresetDefinition>,
    #[serde(rename = "ntkcutstudio.shortcutProfile", default, skip_serializing_if = "Option::is_none")]
    pub shortcut_profile: Option<ShortcutProfileId>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OtioTimeline {
    #[serde(rename = "OTIO_SCHEMA", default = "default_timeline_schema")]
    pub schema: String,
    pub id: String,
    pub name: String,
    pub global_start_time: RationalTime,
    pub tracks: OtioStack,
    #[serde(default)]
    pub metadata: TimelineMetadata,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EffectiveClipParams {
    pub transform: ClipTransform,
    pub color: ClipColorGrade,
    pub audio: ClipAudioSettings,
    pub volume: f64,
    pub pan: f64,
    pub speed: f64,
    pub speed_ramp: Option<SpeedRampConfig>,
    pub mask: Option<ClipMaskSettings>,
    pub watermark_removals: Vec<WatermarkRemovalRegion>,
    pub auto_duck: bool,
    pub style_preset: Option<String>,
    pub preset_fx: EvaluatedPresetStackOutput,
}

pub fn evaluate_easing(t: f64, mode: EasingMode, handles: [f64; 4]) -> f64 {
    let c = t.clamp(0.0, 1.0);
    match mode {
        EasingMode::Linear => c,
        EasingMode::EaseIn => c * c * c,
        EasingMode::EaseOut => 1.0 - (1.0 - c).powi(3),
        EasingMode::EaseInOut => {
            if c < 0.5 {
                4.0 * c * c * c
            } else {
                1.0 - (-2.0 * c + 2.0).powi(3) / 2.0
            }
        }
        EasingMode::Bezier => {
            let y1 = handles[1];
            let y2 = handles[3];
            let u = 1.0 - c;
            3.0 * u * u * c * y1 + 3.0 * u * c * c * y2 + c * c * c
        }
    }
}

pub fn evaluate_keyframed_value(
    base_value: f64,
    keyframes: Option<&[Keyframe]>,
    local_frame: i64,
) -> f64 {
    let Some(kfs) = keyframes else {
        return base_value;
    };
    if kfs.is_empty() {
        return base_value;
    }
    let mut sorted = kfs.to_vec();
    sorted.sort_by_key(|k| k.time.value);
    if local_frame <= sorted[0].time.value {
        return sorted[0].value;
    }
    let last = sorted.last().unwrap();
    if local_frame >= last.time.value {
        return last.value;
    }
    for w in sorted.windows(2) {
        let k0 = &w[0];
        let k1 = &w[1];
        if local_frame >= k0.time.value && local_frame <= k1.time.value {
            let span = (k1.time.value - k0.time.value).max(1) as f64;
            let t = (local_frame - k0.time.value) as f64 / span;
            let handles = k0.handles.unwrap_or([0.25, 0.1, 0.25, 1.0]);
            return k0.value + (k1.value - k0.value) * evaluate_easing(t, k0.easing, handles);
        }
    }
    base_value
}

/// Merge Pro parameters + keyframes + non-destructive Simple modifiers + Clip Preset Stack + active Adjustment Layers.
pub fn compute_effective_clip_params(
    clip: &OtioClip,
    local_frame: i64,
    adjustment_stack: &[PresetStackItem],
) -> EffectiveClipParams {
    let pro = &clip.metadata.pro;
    let simple = &clip.metadata.simple;
    let kf = &pro.keyframes;

    let mut combined_stack = clip.metadata.preset_stack.clone();
    if !adjustment_stack.is_empty() {
        combined_stack.extend_from_slice(adjustment_stack);
    }
    let preset_fx = evaluate_preset_stack(
        &combined_stack,
        local_frame,
        clip.source_range.duration.value.max(1),
    );

    let transform = ClipTransform {
        position_x: evaluate_keyframed_value(
            pro.transform.position_x,
            kf.position_x.as_deref(),
            local_frame,
        ) + preset_fx.motion_pos_x_delta,
        position_y: evaluate_keyframed_value(
            pro.transform.position_y,
            kf.position_y.as_deref(),
            local_frame,
        ) + preset_fx.motion_pos_y_delta,
        scale_x: evaluate_keyframed_value(
            pro.transform.scale_x,
            kf.scale_x.as_deref(),
            local_frame,
        ) * preset_fx.motion_scale_mult,
        scale_y: evaluate_keyframed_value(
            pro.transform.scale_y,
            kf.scale_y.as_deref(),
            local_frame,
        ) * preset_fx.motion_scale_mult,
        rotation: evaluate_keyframed_value(
            pro.transform.rotation,
            kf.rotation.as_deref(),
            local_frame,
        ) + preset_fx.motion_rot_delta,
        anchor_x: pro.transform.anchor_x,
        anchor_y: pro.transform.anchor_y,
        opacity: evaluate_keyframed_value(
            pro.transform.opacity,
            kf.opacity.as_deref(),
            local_frame,
        )
        .clamp(0.0, 1.0),
    };

    let mut exposure = pro.color.exposure;
    let mut contrast = pro.color.contrast;
    let mut saturation = pro.color.saturation;
    let mut temperature = pro.color.temperature;

    if pro.color.ai_auto_enhance {
        contrast *= 1.12;
        saturation *= 1.14;
        exposure += 0.08;
    }
    match simple.style_preset.as_deref() {
        Some("cinematic") => {
            contrast *= 1.18;
            saturation *= 0.92;
            temperature += 0.12;
        }
        Some("warm-vlog") => {
            temperature += 0.25;
            saturation *= 1.15;
        }
        Some("noir") => {
            saturation = 0.0;
            contrast *= 1.35;
        }
        Some("vivid") => {
            saturation *= 1.38;
            contrast *= 1.1;
        }
        _ => {}
    }

    exposure = (exposure + preset_fx.exposure_delta).clamp(-2.0, 2.0);
    contrast = (contrast * preset_fx.contrast_mult).clamp(0.2, 2.5);
    saturation = (saturation * preset_fx.saturation_mult).clamp(0.0, 2.5);
    temperature = (temperature + preset_fx.temperature_delta).clamp(-1.0, 1.0);

    let mut color = pro.color.clone();
    color.exposure = exposure;
    color.contrast = contrast;
    color.saturation = saturation;
    color.temperature = temperature;
    color.glow = (pro.color.glow + simple.glow_offset + preset_fx.glow_delta).clamp(0.0, 1.0);

    let base_vol = evaluate_keyframed_value(pro.audio.volume, kf.volume.as_deref(), local_frame);
    let volume = (base_vol + simple.volume_offset).clamp(0.0, 2.0);
    let speed = (pro.speed * simple.speed_multiplier).clamp(0.25, 4.0);
    let auto_duck = simple
        .auto_duck_override
        .or(preset_fx.audio_auto_duck_override)
        .unwrap_or(pro.audio.auto_duck);

    let mut audio = pro.audio.clone();
    audio.volume = volume;
    audio.auto_duck = auto_duck;
    audio.eq_low_db = (pro.audio.eq_low_db + preset_fx.audio_eq_low_delta).clamp(-12.0, 12.0);
    audio.eq_mid_db = (pro.audio.eq_mid_db + preset_fx.audio_eq_mid_delta).clamp(-12.0, 12.0);
    audio.eq_high_db = (pro.audio.eq_high_db + preset_fx.audio_eq_high_delta).clamp(-12.0, 12.0);
    if let Some(hp) = preset_fx.audio_high_pass_hz {
        audio.high_pass_hz = pro.audio.high_pass_hz.max(hp);
    }
    if let Some(th) = preset_fx.audio_compressor_threshold_db {
        audio.compressor_threshold_db = th;
    }
    if let Some(ratio) = preset_fx.audio_compressor_ratio {
        audio.compressor_ratio = ratio;
    }
    audio.noise_reduction =
        (pro.audio.noise_reduction + preset_fx.audio_noise_reduction_delta).clamp(0.0, 1.0);

    let watermark_removals = pro
        .watermark_removals
        .iter()
        .filter(|r| r.enabled)
        .cloned()
        .collect();

    EffectiveClipParams {
        transform,
        color,
        audio,
        volume,
        pan: pro.audio.pan,
        speed,
        speed_ramp: pro.speed_ramp.clone(),
        mask: pro.mask.clone(),
        watermark_removals,
        auto_duck,
        style_preset: simple.style_preset.clone(),
        preset_fx,
    }
}

#[derive(Debug, Clone)]
pub struct PositionedTrackItem<'a> {
    pub item: &'a TrackChild,
    pub index: usize,
    pub start: RationalTime,
    pub duration: RationalTime,
    pub end: RationalTime,
}

pub fn get_track_layout(track: &OtioTrack, fps: f64) -> Vec<PositionedTrackItem<'_>> {
    let mut result = Vec::with_capacity(track.children.len());
    let mut cursor = RationalTime::zero(fps);
    for (i, item) in track.children.iter().enumerate() {
        if let TrackChild::Transition(tr) = item {
            let start = RationalTime::new((cursor.value - tr.in_offset.value).max(0), fps);
            let dur = tr.in_offset.add(&tr.out_offset);
            let end = start.add(&dur);
            result.push(PositionedTrackItem {
                item,
                index: i,
                start,
                duration: dur,
                end,
            });
            continue;
        }
        let dur = item.duration(fps);
        let end = cursor.add(&dur);
        result.push(PositionedTrackItem {
            item,
            index: i,
            start: cursor.clone(),
            duration: dur,
            end: end.clone(),
        });
        cursor = end;
    }
    result
}

pub fn get_track_duration(track: &OtioTrack, fps: f64) -> RationalTime {
    let mut cursor = RationalTime::zero(fps);
    for child in &track.children {
        if child.is_transition() {
            continue;
        }
        cursor = cursor.add(&child.duration(fps));
    }
    cursor
}

pub fn get_timeline_duration(timeline: &OtioTimeline) -> RationalTime {
    let fps = timeline.metadata.settings.fps;
    let mut max_frames = 0i64;
    for track in &timeline.tracks.children {
        let d = get_track_duration(track, fps);
        if d.value > max_frames {
            max_frames = d.value;
        }
    }
    RationalTime::new(max_frames, fps)
}

#[derive(Debug, Clone)]
pub struct EvaluatedFrameLayer {
    pub clip_id: String,
    pub z_index: usize,
    pub media_reference: MediaReference,
    pub source_frame: f64,
    pub local_frame: i64,
    pub effective: EffectiveClipParams,
    pub transition_type: Option<RichTransitionType>,
    pub transition_progress: f32,
    pub transition_alpha: f32,
    pub is_incoming_transition: bool,
}

/// Evaluate all active video layers, V2 adjustment layers, speed ramps, and transitions at an exact frame.
/// Mirrors `src/engine/frameEvaluator.ts`.
pub fn evaluate_frame_plan(timeline: &OtioTimeline, frame: i64) -> Vec<EvaluatedFrameLayer> {
    let fps = timeline.metadata.settings.fps;
    let video_tracks: Vec<&OtioTrack> = timeline
        .tracks
        .children
        .iter()
        .filter(|t| t.kind == TrackKind::Video)
        .collect();
    let has_solo = video_tracks.iter().any(|t| t.metadata.track.solo);

    // Reverse so V1 renders at bottom (zIndex 0) and V2..Vn composite above it
    let ordered: Vec<&OtioTrack> = video_tracks.into_iter().rev().collect();

    // Pass 1: Collect active adjustment layer preset stacks per track
    let track_adj_lists: Vec<Vec<PresetStackItem>> = ordered
        .iter()
        .map(|track| {
            let hdr = &track.metadata.track;
            if hdr.muted || !track.enabled || (has_solo && !hdr.solo) {
                return Vec::new();
            }
            let layout = get_track_layout(track, fps);
            for entry in layout {
                if let TrackChild::Clip(clip) = entry.item {
                    if clip.enabled
                        && clip.metadata.is_adjustment_layer.unwrap_or(false)
                        && frame >= entry.start.value
                        && frame < entry.end.value
                    {
                        return clip.metadata.preset_stack.clone();
                    }
                }
            }
            Vec::new()
        })
        .collect();

    let mut layers = Vec::new();

    for (t_idx, track) in ordered.iter().enumerate() {
        let hdr = &track.metadata.track;
        if hdr.muted || !track.enabled || (has_solo && !hdr.solo) {
            continue;
        }
        let mut adj_stack = Vec::new();
        for upper in (t_idx + 1)..ordered.len() {
            adj_stack.extend(track_adj_lists[upper].iter().cloned());
        }

        let layout = get_track_layout(track, fps);
        let active_tr = layout.iter().find(|e| {
            matches!(e.item, TrackChild::Transition(_))
                && frame >= e.start.value
                && frame < e.end.value
        });
        let active_clip = layout.iter().find(|e| {
            matches!(e.item, TrackChild::Clip(c) if c.enabled)
                && frame >= e.start.value
                && frame < e.end.value
        });

        let Some(clip_entry) = active_clip else {
            continue;
        };
        let TrackChild::Clip(clip) = clip_entry.item else {
            continue;
        };
        if clip.metadata.is_adjustment_layer.unwrap_or(false) {
            continue;
        }

        let local_frame = frame - clip_entry.start.value;
        let eff = compute_effective_clip_params(clip, local_frame, &adj_stack);

        let mut transition_type = None;
        let mut transition_progress = 0.0f32;
        let mut transition_alpha = 1.0f32;
        let mut is_incoming = false;

        if let Some(tr_entry) = active_tr {
            if let TrackChild::Transition(tr) = tr_entry.item {
                let span = (tr.in_offset.value + tr.out_offset.value).max(1) as f64;
                let progress = ((frame - tr_entry.start.value) as f64 / span).clamp(0.0, 1.0) as f32;
                transition_type = Some(tr.transition_type);
                transition_progress = progress;

                if clip_entry.index < tr_entry.index {
                    transition_alpha = 1.0 - progress;
                    is_incoming = false;

                    if let Some(next_entry) = layout
                        .iter()
                        .find(|e| e.index > tr_entry.index && matches!(e.item, TrackChild::Clip(_)))
                    {
                        if let TrackChild::Clip(incoming) = next_entry.item {
                            let inc_local = (progress as f64 * span).round().max(0.0) as i64;
                            let inc_eff = compute_effective_clip_params(incoming, inc_local, &adj_stack);
                            let inc_src = incoming.source_range.start_time.value as f64
                                + map_timeline_frame_to_source_frame(
                                    inc_local,
                                    incoming.source_range.duration.value,
                                    inc_eff.speed,
                                    inc_eff.speed_ramp.as_ref(),
                                );
                            layers.push(EvaluatedFrameLayer {
                                clip_id: incoming.id.clone(),
                                z_index: t_idx * 10 + 1,
                                media_reference: incoming.media_reference.clone(),
                                source_frame: inc_src,
                                local_frame: inc_local,
                                effective: inc_eff,
                                transition_type: Some(tr.transition_type),
                                transition_progress: progress,
                                transition_alpha: progress,
                                is_incoming_transition: true,
                            });
                        }
                    }
                } else {
                    transition_alpha = progress;
                    is_incoming = true;

                    if let Some(prev_entry) = layout
                        .iter()
                        .rev()
                        .find(|e| e.index < tr_entry.index && matches!(e.item, TrackChild::Clip(_)))
                    {
                        if let TrackChild::Clip(outgoing) = prev_entry.item {
                            let out_local = (outgoing.source_range.duration.value - 1).max(0);
                            let out_eff = compute_effective_clip_params(outgoing, out_local, &adj_stack);
                            let out_src = outgoing.source_range.start_time.value as f64
                                + map_timeline_frame_to_source_frame(
                                    out_local,
                                    outgoing.source_range.duration.value,
                                    out_eff.speed,
                                    out_eff.speed_ramp.as_ref(),
                                );
                            layers.push(EvaluatedFrameLayer {
                                clip_id: format!("{}-tail", outgoing.id),
                                z_index: t_idx * 10,
                                media_reference: outgoing.media_reference.clone(),
                                source_frame: out_src,
                                local_frame: out_local,
                                effective: out_eff,
                                transition_type: Some(tr.transition_type),
                                transition_progress: progress,
                                transition_alpha: 1.0 - progress,
                                is_incoming_transition: false,
                            });
                        }
                    }
                }
            }
        }

        let mapped_offset = map_timeline_frame_to_source_frame(
            local_frame,
            clip.source_range.duration.value,
            eff.speed,
            eff.speed_ramp.as_ref(),
        );
        let source_frame = clip.source_range.start_time.value as f64 + mapped_offset;

        layers.push(EvaluatedFrameLayer {
            clip_id: clip.id.clone(),
            z_index: t_idx * 10 + if is_incoming { 3 } else { 2 },
            media_reference: clip.media_reference.clone(),
            source_frame,
            local_frame,
            effective: eff,
            transition_type,
            transition_progress,
            transition_alpha,
            is_incoming_transition: is_incoming,
        });
    }

    layers.sort_by_key(|l| l.z_index);
    layers
}

pub fn serialize_otio(timeline: &OtioTimeline) -> Result<String, OtioError> {
    Ok(serde_json::to_string_pretty(timeline)?)
}

pub fn deserialize_otio(raw_json: &str) -> Result<OtioTimeline, OtioError> {
    let timeline: OtioTimeline = serde_json::from_str(raw_json)?;
    if timeline.schema != "Timeline.1" {
        return Err(OtioError::InvalidRootSchema(timeline.schema));
    }
    Ok(timeline)
}

pub fn create_gap(id: impl Into<String>, duration_frames: i64, fps: f64) -> OtioGap {
    OtioGap {
        schema: default_gap_schema(),
        id: id.into(),
        name: "Gap".to_string(),
        source_range: TimeRange::new(
            RationalTime::zero(fps),
            RationalTime::new(duration_frames.max(1), fps),
        ),
        effects: Vec::new(),
        markers: Vec::new(),
        metadata: BTreeMap::new(),
    }
}

pub fn create_empty_timeline(name: impl Into<String>, fps: f64, width: u32, height: u32) -> OtioTimeline {
    OtioTimeline {
        schema: default_timeline_schema(),
        id: "timeline-1".to_string(),
        name: name.into(),
        global_start_time: RationalTime::zero(fps),
        tracks: OtioStack {
            schema: default_stack_schema(),
            id: "root-stack".to_string(),
            name: "tracks".to_string(),
            source_range: None,
            children: vec![
                OtioTrack {
                    schema: default_track_schema(),
                    id: "track-v2".to_string(),
                    name: "V2 Overlay / FX".to_string(),
                    kind: TrackKind::Video,
                    enabled: true,
                    children: Vec::new(),
                    effects: Vec::new(),
                    markers: Vec::new(),
                    metadata: TrackMetadata {
                        track: TrackHeaderState {
                            code: "V2".to_string(),
                            ..Default::default()
                        },
                        extra: BTreeMap::new(),
                    },
                },
                OtioTrack {
                    schema: default_track_schema(),
                    id: "track-v1".to_string(),
                    name: "V1 Main Video".to_string(),
                    kind: TrackKind::Video,
                    enabled: true,
                    children: Vec::new(),
                    effects: Vec::new(),
                    markers: Vec::new(),
                    metadata: TrackMetadata {
                        track: TrackHeaderState {
                            code: "V1".to_string(),
                            target_patched: true,
                            ..Default::default()
                        },
                        extra: BTreeMap::new(),
                    },
                },
                OtioTrack {
                    schema: default_track_schema(),
                    id: "track-a1".to_string(),
                    name: "A1 Dialogue".to_string(),
                    kind: TrackKind::Audio,
                    enabled: true,
                    children: Vec::new(),
                    effects: Vec::new(),
                    markers: Vec::new(),
                    metadata: TrackMetadata {
                        track: TrackHeaderState {
                            code: "A1".to_string(),
                            ..Default::default()
                        },
                        extra: BTreeMap::new(),
                    },
                },
                OtioTrack {
                    schema: default_track_schema(),
                    id: "track-a2".to_string(),
                    name: "A2 Music".to_string(),
                    kind: TrackKind::Audio,
                    enabled: true,
                    children: Vec::new(),
                    effects: Vec::new(),
                    markers: Vec::new(),
                    metadata: TrackMetadata {
                        track: TrackHeaderState {
                            code: "A2".to_string(),
                            ..Default::default()
                        },
                        extra: BTreeMap::new(),
                    },
                },
            ],
            effects: Vec::new(),
            markers: Vec::new(),
            metadata: BTreeMap::new(),
        },
        metadata: TimelineMetadata {
            settings: ProjectSettings {
                fps,
                width,
                height,
                ..Default::default()
            },
            ..Default::default()
        },
    }
}
