//! Unified Effects, Transitions & Preset System.
//! 1:1 Rust port of `src/core/presetRegistry.ts`.

use crate::cube_lut::{build_builtin_3d_lut, BuiltInLutStyle, CubeLutData};
use crate::rational_time::RationalTime;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use thiserror::Error;

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum PresetBundleError {
    #[error("invalid JSON syntax in preset bundle: {0}")]
    InvalidJson(String),
    #[error("unsupported preset bundle schema '{0}' (expected \"ntkcutstudio.preset-bundle.v1\")")]
    UnsupportedSchema(String),
    #[error("preset bundle contains no valid preset entries")]
    EmptyPresets,
    #[error("preset '{id}' has invalid intensity {intensity} (must be 0..=100)")]
    InvalidIntensity { id: String, intensity: String },
}

pub const PRESET_BUNDLE_SCHEMA: &str = "ntkcutstudio.preset-bundle.v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PresetCategory {
    Cinematic,
    Vintage,
    Color,
    Social,
    Motion,
    Text,
    Audio,
    Lut,
    Custom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PresetBlendMode {
    Normal,
    Screen,
    Multiply,
    Overlay,
    SoftLight,
}

impl Default for PresetBlendMode {
    fn default() -> Self {
        Self::Normal
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ShortcutProfileId {
    #[serde(rename = "ntk")]
    Ntk,
    #[serde(rename = "premiere")]
    Premiere,
    #[serde(rename = "davinci")]
    Davinci,
    #[serde(rename = "capcut")]
    Capcut,
}

impl Default for ShortcutProfileId {
    fn default() -> Self {
        Self::Ntk
    }
}

/// All 12+ rich transitions supported across Web WebGPU and Native wgpu.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum RichTransitionType {
    #[serde(rename = "SMPTE_Dissolve")]
    SmpteDissolve,
    #[serde(rename = "Dip_To_Black")]
    DipToBlack,
    #[serde(rename = "Dip_To_White")]
    DipToWhite,
    #[serde(rename = "Wipe_Left")]
    WipeLeft,
    #[serde(rename = "Slide_Push")]
    SlidePush,
    #[serde(rename = "Smooth_Zoom")]
    SmoothZoom,
    #[serde(rename = "Whip_Spin")]
    WhipSpin,
    #[serde(rename = "Flip_3D")]
    Flip3D,
    #[serde(rename = "Light_Leak")]
    LightLeak,
    #[serde(rename = "Film_Burn")]
    FilmBurn,
    #[serde(rename = "Glitch_RGB")]
    GlitchRgb,
    #[serde(rename = "Audio_Sweep")]
    AudioSweep,
}

impl RichTransitionType {
    /// Numeric WGSL shader transition code matching `src/core/wgslPipeline.ts` and `compositor.wgsl`.
    pub fn wgsl_code(self) -> f32 {
        match self {
            Self::SmpteDissolve => 1.0,
            Self::DipToBlack => 2.0,
            Self::DipToWhite => 3.0,
            Self::WipeLeft => 4.0,
            Self::LightLeak => 5.0,
            Self::FilmBurn => 6.0,
            Self::GlitchRgb => 7.0,
            Self::SlidePush => 8.0,
            Self::SmoothZoom => 9.0,
            Self::WhipSpin => 10.0,
            Self::Flip3D => 11.0,
            Self::AudioSweep => 12.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MotionPattern {
    None,
    EaseZoomIn,
    CutPunch,
    HandheldFloat,
    SocialPop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TextAnimation {
    None,
    KineticPop,
    SlideUp,
    Typewriter,
    FadeGlow,
}

impl Default for TextAnimation {
    fn default() -> Self {
        Self::None
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PresetKeyframeEasing {
    Linear,
    EaseIn,
    EaseOut,
    EaseInOut,
    Bezier,
}

impl Default for PresetKeyframeEasing {
    fn default() -> Self {
        Self::EaseInOut
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetKeyframe {
    pub id: String,
    pub time: RationalTime,
    pub value: f64,
    #[serde(default)]
    pub easing: PresetKeyframeEasing,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handles: Option<[f64; 4]>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetEffectParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exposure: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contrast: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saturation: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub glow: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vignette: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grain: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sharpen: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rgb_split: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motion_blur: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tint_overlay_hex: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub built_in_lut_style: Option<BuiltInLutStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motion_pattern: Option<MotionPattern>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motion_strength: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_animation: Option<TextAnimation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_font_size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_bg_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_position_y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_eq_low_db: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_eq_mid_db: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_eq_high_db: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_high_pass_hz: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_compressor_threshold_db: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_compressor_ratio: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_noise_reduction: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_reverb_mix: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_auto_duck: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetStackItem {
    pub id: String,
    pub preset_id: String,
    pub name: String,
    pub category: PresetCategory,
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Master intensity 0..=100
    #[serde(default = "default_intensity")]
    pub intensity: f64,
    #[serde(default)]
    pub blend_mode: PresetBlendMode,
    #[serde(default)]
    pub params: PresetEffectParams,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_lut: Option<CubeLutData>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyframes: Option<BTreeMap<String, Vec<PresetKeyframe>>>,
}

fn default_true() -> bool {
    true
}

fn default_intensity() -> f64 {
    100.0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetDefinition {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub short_desc: String,
    pub category: PresetCategory,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub preview_gradient: String,
    #[serde(default)]
    pub accent_hex: String,
    #[serde(default = "default_intensity")]
    pub default_intensity: f64,
    #[serde(default)]
    pub default_blend_mode: PresetBlendMode,
    #[serde(default)]
    pub params: PresetEffectParams,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_user_custom: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bundled_stack: Option<Vec<PresetStackItem>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_lut: Option<CubeLutData>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransitionPresetDefinition {
    pub id: String,
    pub name: String,
    pub transition_type: RichTransitionType,
    pub default_duration_frames: i64,
    pub audio_synced_sweep: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetBundleManifest {
    pub schema: String,
    pub name: String,
    pub exported_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    pub presets: Vec<PresetDefinition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shortcut_profile: Option<ShortcutProfileId>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TintOverlaySpec {
    pub hex: String,
    pub blend_mode: PresetBlendMode,
    pub opacity: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ActiveLutSpec {
    pub lut: CubeLutData,
    pub intensity: f64,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct TextOverrideSpec {
    pub font_size: Option<f64>,
    pub color: Option<String>,
    pub background_color: Option<String>,
    pub position_y: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EvaluatedPresetStackOutput {
    pub exposure_delta: f64,
    pub contrast_mult: f64,
    pub saturation_mult: f64,
    pub temperature_delta: f64,
    pub glow_delta: f64,
    pub vignette: f64,
    pub grain: f64,
    pub sharpen: f64,
    pub rgb_split: f64,
    pub motion_blur: f64,
    pub tint_overlay: Option<TintOverlaySpec>,
    pub active_lut: Option<ActiveLutSpec>,
    pub motion_scale_mult: f64,
    pub motion_pos_x_delta: f64,
    pub motion_pos_y_delta: f64,
    pub motion_rot_delta: f64,
    pub text_animation: TextAnimation,
    pub text_override: Option<TextOverrideSpec>,
    pub audio_eq_low_delta: f64,
    pub audio_eq_mid_delta: f64,
    pub audio_eq_high_delta: f64,
    pub audio_high_pass_hz: Option<f64>,
    pub audio_compressor_threshold_db: Option<f64>,
    pub audio_compressor_ratio: Option<f64>,
    pub audio_noise_reduction_delta: f64,
    pub audio_reverb_mix: f64,
    pub audio_auto_duck_override: Option<bool>,
}

impl Default for EvaluatedPresetStackOutput {
    fn default() -> Self {
        Self {
            exposure_delta: 0.0,
            contrast_mult: 1.0,
            saturation_mult: 1.0,
            temperature_delta: 0.0,
            glow_delta: 0.0,
            vignette: 0.0,
            grain: 0.0,
            sharpen: 0.0,
            rgb_split: 0.0,
            motion_blur: 0.0,
            tint_overlay: None,
            active_lut: None,
            motion_scale_mult: 1.0,
            motion_pos_x_delta: 0.0,
            motion_pos_y_delta: 0.0,
            motion_rot_delta: 0.0,
            text_animation: TextAnimation::None,
            text_override: None,
            audio_eq_low_delta: 0.0,
            audio_eq_mid_delta: 0.0,
            audio_eq_high_delta: 0.0,
            audio_high_pass_hz: None,
            audio_compressor_threshold_db: None,
            audio_compressor_ratio: None,
            audio_noise_reduction_delta: 0.0,
            audio_reverb_mix: 0.0,
            audio_auto_duck_override: None,
        }
    }
}

pub fn builtin_transitions() -> Vec<TransitionPresetDefinition> {
    vec![
        TransitionPresetDefinition { id: "tr-cross-dissolve".into(), name: "Cross Dissolve".into(), transition_type: RichTransitionType::SmpteDissolve, default_duration_frames: 24, audio_synced_sweep: false },
        TransitionPresetDefinition { id: "tr-dip-black".into(), name: "Dip to Black".into(), transition_type: RichTransitionType::DipToBlack, default_duration_frames: 24, audio_synced_sweep: false },
        TransitionPresetDefinition { id: "tr-dip-white".into(), name: "Dip to White".into(), transition_type: RichTransitionType::DipToWhite, default_duration_frames: 18, audio_synced_sweep: false },
        TransitionPresetDefinition { id: "tr-wipe-left".into(), name: "Directional Wipe".into(), transition_type: RichTransitionType::WipeLeft, default_duration_frames: 20, audio_synced_sweep: false },
        TransitionPresetDefinition { id: "tr-slide-push".into(), name: "Slide Push".into(), transition_type: RichTransitionType::SlidePush, default_duration_frames: 18, audio_synced_sweep: true },
        TransitionPresetDefinition { id: "tr-smooth-zoom".into(), name: "Smooth Zoom".into(), transition_type: RichTransitionType::SmoothZoom, default_duration_frames: 16, audio_synced_sweep: true },
        TransitionPresetDefinition { id: "tr-whip-spin".into(), name: "Whip Spin".into(), transition_type: RichTransitionType::WhipSpin, default_duration_frames: 14, audio_synced_sweep: true },
        TransitionPresetDefinition { id: "tr-flip-3d".into(), name: "3D Perspective Flip".into(), transition_type: RichTransitionType::Flip3D, default_duration_frames: 22, audio_synced_sweep: false },
        TransitionPresetDefinition { id: "tr-light-leak".into(), name: "Warm Light Leak".into(), transition_type: RichTransitionType::LightLeak, default_duration_frames: 22, audio_synced_sweep: false },
        TransitionPresetDefinition { id: "tr-film-burn".into(), name: "35mm Film Burn".into(), transition_type: RichTransitionType::FilmBurn, default_duration_frames: 20, audio_synced_sweep: true },
        TransitionPresetDefinition { id: "tr-glitch-rgb".into(), name: "Glitch RGB Split".into(), transition_type: RichTransitionType::GlitchRgb, default_duration_frames: 12, audio_synced_sweep: true },
        TransitionPresetDefinition { id: "tr-audio-sweep".into(), name: "Audio-Synced Whoosh".into(), transition_type: RichTransitionType::AudioSweep, default_duration_frames: 18, audio_synced_sweep: true },
    ]
}

pub fn builtin_presets() -> Vec<PresetDefinition> {
    vec![
        PresetDefinition {
            id: "lut-teal-orange".into(),
            name: "Blockbuster Teal & Orange".into(),
            short_desc: "Warm skin tones & deep cyan shadows via 3D LUT".into(),
            category: PresetCategory::Cinematic,
            tags: vec!["cinematic".into(), "lut".into()],
            preview_gradient: "linear-gradient(135deg, #0e7490 0%, #f97316 100%)".into(),
            accent_hex: "#f97316".into(),
            default_intensity: 85.0,
            default_blend_mode: PresetBlendMode::Normal,
            params: PresetEffectParams {
                built_in_lut_style: Some(BuiltInLutStyle::TealOrange),
                contrast: Some(0.12),
                vignette: Some(0.25),
                ..Default::default()
            },
            is_user_custom: None,
            bundled_stack: None,
            custom_lut: None,
        },
        PresetDefinition {
            id: "lut-kodak-2383".into(),
            name: "Kodak 2383 Print Film".into(),
            short_desc: "Classic 35mm theatrical contrast & gentle grain".into(),
            category: PresetCategory::Vintage,
            tags: vec!["film".into(), "lut".into()],
            preview_gradient: "linear-gradient(135deg, #78350f 0%, #f59e0b 100%)".into(),
            accent_hex: "#f59e0b".into(),
            default_intensity: 90.0,
            default_blend_mode: PresetBlendMode::Normal,
            params: PresetEffectParams {
                built_in_lut_style: Some(BuiltInLutStyle::Kodak2383),
                grain: Some(0.28),
                vignette: Some(0.22),
                ..Default::default()
            },
            is_user_custom: None,
            bundled_stack: None,
            custom_lut: None,
        },
        PresetDefinition {
            id: "fx-crisp-social".into(),
            name: "Crisp Social Pop".into(),
            short_desc: "Bright punchy contrast & clarity for Reels/Shorts".into(),
            category: PresetCategory::Social,
            tags: vec!["social".into(), "clean".into()],
            preview_gradient: "linear-gradient(135deg, #2563eb 0%, #22d3ee 100%)".into(),
            accent_hex: "#38bdf8".into(),
            default_intensity: 100.0,
            default_blend_mode: PresetBlendMode::Normal,
            params: PresetEffectParams {
                exposure: Some(0.08),
                contrast: Some(0.14),
                saturation: Some(0.16),
                sharpen: Some(0.35),
                ..Default::default()
            },
            is_user_custom: None,
            bundled_stack: None,
            custom_lut: None,
        },
        PresetDefinition {
            id: "motion-cut-punch".into(),
            name: "Cut Punch Zoom".into(),
            short_desc: "Dynamic fast punch-in on cut with subtle motion blur".into(),
            category: PresetCategory::Motion,
            tags: vec!["motion".into(), "zoom".into()],
            preview_gradient: "linear-gradient(135deg, #7c3aed 0%, #ec4899 100%)".into(),
            accent_hex: "#c084fc".into(),
            default_intensity: 80.0,
            default_blend_mode: PresetBlendMode::Normal,
            params: PresetEffectParams {
                motion_pattern: Some(MotionPattern::CutPunch),
                motion_strength: Some(0.85),
                ..Default::default()
            },
            is_user_custom: None,
            bundled_stack: None,
            custom_lut: None,
        },
        PresetDefinition {
            id: "audio-voice-clarity".into(),
            name: "Podcast Voice Clarity".into(),
            short_desc: "80Hz high-pass, crisp vocal presence & gentle compression".into(),
            category: PresetCategory::Audio,
            tags: vec!["audio".into(), "voice".into()],
            preview_gradient: "linear-gradient(135deg, #059669 0%, #34d399 100%)".into(),
            accent_hex: "#34d399".into(),
            default_intensity: 100.0,
            default_blend_mode: PresetBlendMode::Normal,
            params: PresetEffectParams {
                audio_high_pass_hz: Some(80.0),
                audio_eq_low_db: Some(-1.5),
                audio_eq_mid_db: Some(2.2),
                audio_eq_high_db: Some(3.0),
                audio_compressor_threshold_db: Some(-18.0),
                audio_compressor_ratio: Some(3.2),
                audio_noise_reduction: Some(0.45),
                ..Default::default()
            },
            is_user_custom: None,
            bundled_stack: None,
            custom_lut: None,
        },
    ]
}

pub fn create_preset_stack_item_from_def(def: &PresetDefinition, id_suffix: &str) -> PresetStackItem {
    PresetStackItem {
        id: format!("pstk-{}-{}", def.id, id_suffix),
        preset_id: def.id.clone(),
        name: def.name.clone(),
        category: def.category,
        enabled: true,
        intensity: def.default_intensity.clamp(0.0, 100.0),
        blend_mode: def.default_blend_mode,
        params: def.params.clone(),
        custom_lut: def.custom_lut.clone(),
        keyframes: None,
    }
}

fn ease_out_cubic(t: f64) -> f64 {
    let c = t.clamp(0.0, 1.0);
    1.0 - (1.0 - c).powi(3)
}

fn ease_in_out_quad(t: f64) -> f64 {
    let c = t.clamp(0.0, 1.0);
    if c < 0.5 {
        2.0 * c * c
    } else {
        1.0 - (-2.0 * c + 2.0).powi(2) / 2.0
    }
}

fn eval_preset_easing(t: f64, easing: PresetKeyframeEasing, handles: [f64; 4]) -> f64 {
    let c = t.clamp(0.0, 1.0);
    match easing {
        PresetKeyframeEasing::Linear => c,
        PresetKeyframeEasing::EaseIn => c * c * c,
        PresetKeyframeEasing::EaseOut => 1.0 - (1.0 - c).powi(3),
        PresetKeyframeEasing::EaseInOut => {
            if c < 0.5 {
                4.0 * c * c * c
            } else {
                1.0 - (-2.0 * c + 2.0).powi(3) / 2.0
            }
        }
        PresetKeyframeEasing::Bezier => {
            let y1 = handles[1];
            let y2 = handles[3];
            let u = 1.0 - c;
            3.0 * u * u * c * y1 + 3.0 * u * c * c * y2 + c * c * c
        }
    }
}

pub fn evaluate_preset_keyframed_value(
    base_value: f64,
    keyframes: Option<&[PresetKeyframe]>,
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
            return k0.value + (k1.value - k0.value) * eval_preset_easing(t, k0.easing, handles);
        }
    }
    base_value
}

/// Evaluate an ordered stack of `PresetStackItem`s (clip stack + optional V2 adjustment layers).
pub fn evaluate_preset_stack(
    stack: &[PresetStackItem],
    local_frame: i64,
    duration_frames: i64,
) -> EvaluatedPresetStackOutput {
    let mut out = EvaluatedPresetStackOutput::default();
    let dur = duration_frames.max(1) as f64;
    let progress = if duration_frames > 1 {
        (local_frame as f64 / dur).clamp(0.0, 1.0)
    } else {
        0.0
    };

    for item in stack {
        if !item.enabled {
            continue;
        }
        let kf_map = item.keyframes.as_ref();
        let animated_intensity = evaluate_preset_keyframed_value(
            item.intensity,
            kf_map.and_then(|m| m.get("intensity")).map(|v| v.as_slice()),
            local_frame,
        );
        let strength = (animated_intensity / 100.0).clamp(0.0, 1.0);
        if strength <= 0.001 {
            continue;
        }
        let p = &item.params;

        let eff_num = |key: &str, base: Option<f64>| -> f64 {
            let b = base.unwrap_or(0.0);
            match kf_map.and_then(|m| m.get(key)) {
                Some(kfs) if !kfs.is_empty() => {
                    evaluate_preset_keyframed_value(b, Some(kfs.as_slice()), local_frame)
                }
                _ => b,
            }
        };

        let exposure_val = eff_num("exposure", p.exposure);
        let contrast_val = eff_num("contrast", p.contrast);
        let saturation_val = eff_num("saturation", p.saturation);
        let temperature_val = eff_num("temperature", p.temperature);
        let glow_val = eff_num("glow", p.glow);
        let vignette_val = eff_num("vignette", p.vignette);
        let grain_val = eff_num("grain", p.grain);
        let sharpen_val = eff_num("sharpen", p.sharpen);
        let rgb_split_val = eff_num("rgbSplit", p.rgb_split);
        let motion_blur_val = eff_num("motionBlur", p.motion_blur);

        if exposure_val != 0.0 {
            out.exposure_delta += exposure_val * strength;
        }
        if contrast_val != 0.0 {
            out.contrast_mult *= (1.0 + contrast_val * strength).max(0.2);
        }
        if saturation_val != 0.0 {
            out.saturation_mult *= (1.0 + saturation_val * strength).max(0.0);
        }
        if temperature_val != 0.0 {
            out.temperature_delta += temperature_val * strength;
        }
        if glow_val != 0.0 {
            out.glow_delta += glow_val * strength;
        }
        if vignette_val != 0.0 {
            out.vignette = (out.vignette + vignette_val * strength).min(1.0);
        }
        if grain_val != 0.0 {
            out.grain = (out.grain + grain_val * strength).min(1.0);
        }
        if sharpen_val != 0.0 {
            out.sharpen = (out.sharpen + sharpen_val * strength).min(1.0);
        }
        if rgb_split_val != 0.0 {
            out.rgb_split = (out.rgb_split + rgb_split_val * strength).min(1.0);
        }
        if motion_blur_val != 0.0 {
            out.motion_blur = (out.motion_blur + motion_blur_val * strength).min(1.0);
        }

        if let Some(hex) = &p.tint_overlay_hex {
            if item.blend_mode != PresetBlendMode::Normal {
                out.tint_overlay = Some(TintOverlaySpec {
                    hex: hex.clone(),
                    blend_mode: item.blend_mode,
                    opacity: (0.34 * strength).min(0.55),
                });
            }
        }

        if let Some(custom_lut) = &item.custom_lut {
            out.active_lut = Some(ActiveLutSpec {
                lut: custom_lut.clone(),
                intensity: strength,
            });
        } else if let Some(style) = p.built_in_lut_style {
            out.active_lut = Some(ActiveLutSpec {
                lut: build_builtin_3d_lut(style),
                intensity: strength,
            });
        }

        if let Some(pattern) = p.motion_pattern {
            if pattern != MotionPattern::None {
                let m_str = p.motion_strength.unwrap_or(0.8) * strength;
                match pattern {
                    MotionPattern::None => {}
                    MotionPattern::EaseZoomIn => {
                        out.motion_scale_mult *= 1.0 + ease_in_out_quad(progress) * 0.14 * m_str;
                    }
                    MotionPattern::CutPunch => {
                        let punch_span = (dur * 0.25).min(18.0).max(8.0);
                        let punch_t = (local_frame as f64 / punch_span).clamp(0.0, 1.0);
                        let decay = 1.0 - ease_out_cubic(punch_t);
                        out.motion_scale_mult *= 1.0 + decay * 0.28 * m_str;
                        out.motion_blur = (out.motion_blur + decay * 0.65 * m_str).min(1.0);
                    }
                    MotionPattern::HandheldFloat => {
                        let wave = progress * std::f64::consts::PI * 2.0;
                        out.motion_pos_x_delta += wave.sin() * 0.018 * m_str;
                        out.motion_pos_y_delta += (wave * 1.4).cos() * 0.014 * m_str;
                        out.motion_rot_delta += (wave * 0.8).sin() * 1.1 * m_str;
                        out.motion_scale_mult *= 1.0 + 0.04 * m_str;
                    }
                    MotionPattern::SocialPop => {
                        let pop_span = (dur * 0.2).min(14.0).max(8.0);
                        let pop_t = (local_frame as f64 / pop_span).clamp(0.0, 1.0);
                        let overshoot = if pop_t < 1.0 {
                            0.82 + ease_out_cubic(pop_t) * 0.23
                                - (pop_t * std::f64::consts::PI).sin() * 0.05
                        } else {
                            1.0
                        };
                        out.motion_scale_mult *= 1.0 + (overshoot - 1.0) * m_str;
                    }
                }
            }
        }

        if let Some(anim) = p.text_animation {
            if anim != TextAnimation::None {
                out.text_animation = anim;
                out.text_override = Some(TextOverrideSpec {
                    font_size: p.text_font_size,
                    color: p.text_color.clone(),
                    background_color: p.text_bg_color.clone(),
                    position_y: p.text_position_y,
                });
            }
        }

        if let Some(v) = p.audio_eq_low_db {
            out.audio_eq_low_delta += v * strength;
        }
        if let Some(v) = p.audio_eq_mid_db {
            out.audio_eq_mid_delta += v * strength;
        }
        if let Some(v) = p.audio_eq_high_db {
            out.audio_eq_high_delta += v * strength;
        }
        if let Some(hz) = p.audio_high_pass_hz {
            let scaled = (hz * strength).round();
            out.audio_high_pass_hz = Some(out.audio_high_pass_hz.unwrap_or(0.0).max(scaled));
        }
        if let Some(th) = p.audio_compressor_threshold_db {
            out.audio_compressor_threshold_db = Some(th);
        }
        if let Some(ratio) = p.audio_compressor_ratio {
            out.audio_compressor_ratio = Some((1.0 + (ratio - 1.0) * strength).max(1.0));
        }
        if let Some(nr) = p.audio_noise_reduction {
            out.audio_noise_reduction_delta += nr * strength;
        }
        if let Some(rev) = p.audio_reverb_mix {
            out.audio_reverb_mix = (out.audio_reverb_mix + rev * strength).min(1.0);
        }
        if let Some(duck) = p.audio_auto_duck {
            if strength >= 0.25 {
                out.audio_auto_duck_override = Some(duck);
            }
        }
    }

    out.contrast_mult = out.contrast_mult.clamp(0.2, 2.6);
    out.saturation_mult = out.saturation_mult.clamp(0.0, 2.6);
    out.temperature_delta = out.temperature_delta.clamp(-1.0, 1.0);
    out.glow_delta = out.glow_delta.clamp(0.0, 1.0);
    out
}

/// Serialize presets into an open `ntkcutstudio.preset-bundle.v1` JSON manifest.
pub fn serialize_preset_bundle(
    presets: Vec<PresetDefinition>,
    bundle_name: impl Into<String>,
    exported_at: impl Into<String>,
    shortcut_profile: Option<ShortcutProfileId>,
) -> Result<String, PresetBundleError> {
    let manifest = PresetBundleManifest {
        schema: PRESET_BUNDLE_SCHEMA.to_string(),
        name: bundle_name.into(),
        exported_at: exported_at.into(),
        notes: Some(
            "Open JSON preset bundle for NTK CutStudio native and web workspaces.".to_string(),
        ),
        presets,
        shortcut_profile,
    };
    serde_json::to_string_pretty(&manifest)
        .map_err(|e| PresetBundleError::InvalidJson(e.to_string()))
}

/// Parse and strictly validate an `ntkcutstudio.preset-bundle.v1` JSON manifest.
pub fn parse_preset_bundle(raw_json: &str) -> Result<PresetBundleManifest, PresetBundleError> {
    let mut parsed: PresetBundleManifest = serde_json::from_str(raw_json)
        .map_err(|e| PresetBundleError::InvalidJson(e.to_string()))?;
    if parsed.schema != PRESET_BUNDLE_SCHEMA {
        return Err(PresetBundleError::UnsupportedSchema(parsed.schema));
    }
    if parsed.presets.is_empty() {
        return Err(PresetBundleError::EmptyPresets);
    }
    for preset in &mut parsed.presets {
        if !preset.default_intensity.is_finite()
            || !(0.0..=100.0).contains(&preset.default_intensity)
        {
            return Err(PresetBundleError::InvalidIntensity {
                id: preset.id.clone(),
                intensity: preset.default_intensity.to_string(),
            });
        }
        preset.is_user_custom = Some(true);
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluates_keyframed_intensity_and_stacked_presets() {
        let presets = builtin_presets();
        let mut item = create_preset_stack_item_from_def(&presets[0], "1");
        let mut kfs = BTreeMap::new();
        kfs.insert(
            "intensity".to_string(),
            vec![
                PresetKeyframe {
                    id: "kf0".into(),
                    time: RationalTime::new(0, 30.0),
                    value: 0.0,
                    easing: PresetKeyframeEasing::Linear,
                    handles: None,
                },
                PresetKeyframe {
                    id: "kf1".into(),
                    time: RationalTime::new(30, 30.0),
                    value: 100.0,
                    easing: PresetKeyframeEasing::Linear,
                    handles: None,
                },
            ],
        );
        item.keyframes = Some(kfs);

        let at_start = evaluate_preset_stack(&[item.clone()], 0, 60);
        assert!(at_start.active_lut.is_none());
        let at_mid = evaluate_preset_stack(&[item], 15, 60);
        let lut = at_mid.active_lut.expect("LUT active at frame 15");
        assert!((lut.intensity - 0.5).abs() < 1e-4);
    }

    #[test]
    fn preset_bundle_roundtrip_and_malformed_rejection() {
        let json = serialize_preset_bundle(
            builtin_presets(),
            "Studio Pack",
            "2026-12-01T00:00:00Z",
            Some(ShortcutProfileId::Davinci),
        )
        .expect("serialize bundle");
        let parsed = parse_preset_bundle(&json).expect("parse valid bundle");
        assert_eq!(parsed.presets.len(), 5);
        assert_eq!(parsed.shortcut_profile, Some(ShortcutProfileId::Davinci));

        assert!(matches!(
            parse_preset_bundle("not json"),
            Err(PresetBundleError::InvalidJson(_))
        ));
        assert!(matches!(
            parse_preset_bundle(r#"{"schema":"wrong.v0","name":"x","exportedAt":"now","presets":[]}"#),
            Err(PresetBundleError::UnsupportedSchema(_))
        ));
        assert!(matches!(
            parse_preset_bundle(r#"{"schema":"ntkcutstudio.preset-bundle.v1","name":"x","exportedAt":"now","presets":[]}"#),
            Err(PresetBundleError::EmptyPresets)
        ));
    }
}
