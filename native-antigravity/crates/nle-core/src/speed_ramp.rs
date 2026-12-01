//! Variable-speed Speed Ramp / Time-Remapping kernel.
//! 1:1 Rust port of `src/core/speedRamp.ts`.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SpeedRampEasing {
    #[serde(rename = "linear")]
    Linear,
    #[serde(rename = "ease-in")]
    EaseIn,
    #[serde(rename = "ease-out")]
    EaseOut,
    #[serde(rename = "ease-in-out")]
    EaseInOut,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SpeedRampPresetId {
    #[serde(rename = "none")]
    None,
    #[serde(rename = "hero-moment")]
    HeroMoment,
    #[serde(rename = "montage")]
    Montage,
    #[serde(rename = "bullet-time")]
    BulletTime,
    #[serde(rename = "jump-in")]
    JumpIn,
    #[serde(rename = "flash-out")]
    FlashOut,
    #[serde(rename = "custom")]
    Custom,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedRampPoint {
    pub normalized_time: f64,
    pub speed: f64,
    pub easing: SpeedRampEasing,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedRampConfig {
    pub enabled: bool,
    pub preset_id: SpeedRampPresetId,
    pub points: Vec<SpeedRampPoint>,
    #[serde(default = "default_true")]
    pub preserve_audio_pitch: bool,
}

fn default_true() -> bool {
    true
}

impl Default for SpeedRampConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            preset_id: SpeedRampPresetId::None,
            points: vec![
                SpeedRampPoint {
                    normalized_time: 0.0,
                    speed: 1.0,
                    easing: SpeedRampEasing::Linear,
                },
                SpeedRampPoint {
                    normalized_time: 1.0,
                    speed: 1.0,
                    easing: SpeedRampEasing::Linear,
                },
            ],
            preserve_audio_pitch: true,
        }
    }
}

pub fn create_speed_ramp_from_preset(preset_id: SpeedRampPresetId) -> SpeedRampConfig {
    let points = match preset_id {
        SpeedRampPresetId::None | SpeedRampPresetId::Custom => vec![
            SpeedRampPoint { normalized_time: 0.0, speed: 1.0, easing: SpeedRampEasing::Linear },
            SpeedRampPoint { normalized_time: 1.0, speed: 1.0, easing: SpeedRampEasing::Linear },
        ],
        SpeedRampPresetId::HeroMoment => vec![
            SpeedRampPoint { normalized_time: 0.0, speed: 2.2, easing: SpeedRampEasing::EaseOut },
            SpeedRampPoint { normalized_time: 0.25, speed: 0.45, easing: SpeedRampEasing::EaseInOut },
            SpeedRampPoint { normalized_time: 0.72, speed: 0.45, easing: SpeedRampEasing::EaseIn },
            SpeedRampPoint { normalized_time: 1.0, speed: 2.2, easing: SpeedRampEasing::Linear },
        ],
        SpeedRampPresetId::Montage => vec![
            SpeedRampPoint { normalized_time: 0.0, speed: 0.65, easing: SpeedRampEasing::EaseIn },
            SpeedRampPoint { normalized_time: 0.35, speed: 2.6, easing: SpeedRampEasing::EaseOut },
            SpeedRampPoint { normalized_time: 0.65, speed: 0.7, easing: SpeedRampEasing::EaseInOut },
            SpeedRampPoint { normalized_time: 1.0, speed: 1.8, easing: SpeedRampEasing::Linear },
        ],
        SpeedRampPresetId::BulletTime => vec![
            SpeedRampPoint { normalized_time: 0.0, speed: 1.4, easing: SpeedRampEasing::EaseOut },
            SpeedRampPoint { normalized_time: 0.3, speed: 0.3, easing: SpeedRampEasing::EaseInOut },
            SpeedRampPoint { normalized_time: 0.7, speed: 0.3, easing: SpeedRampEasing::EaseIn },
            SpeedRampPoint { normalized_time: 1.0, speed: 1.4, easing: SpeedRampEasing::Linear },
        ],
        SpeedRampPresetId::JumpIn => vec![
            SpeedRampPoint { normalized_time: 0.0, speed: 3.0, easing: SpeedRampEasing::EaseOut },
            SpeedRampPoint { normalized_time: 0.28, speed: 1.0, easing: SpeedRampEasing::Linear },
            SpeedRampPoint { normalized_time: 1.0, speed: 1.0, easing: SpeedRampEasing::Linear },
        ],
        SpeedRampPresetId::FlashOut => vec![
            SpeedRampPoint { normalized_time: 0.0, speed: 1.0, easing: SpeedRampEasing::Linear },
            SpeedRampPoint { normalized_time: 0.72, speed: 1.0, easing: SpeedRampEasing::EaseIn },
            SpeedRampPoint { normalized_time: 1.0, speed: 3.2, easing: SpeedRampEasing::Linear },
        ],
    };
    SpeedRampConfig {
        enabled: preset_id != SpeedRampPresetId::None,
        preset_id,
        points,
        preserve_audio_pitch: true,
    }
}

fn eval_ease(t: f64, easing: SpeedRampEasing) -> f64 {
    let c = t.clamp(0.0, 1.0);
    match easing {
        SpeedRampEasing::Linear => c,
        SpeedRampEasing::EaseIn => c * c * c,
        SpeedRampEasing::EaseOut => 1.0 - (1.0 - c).powi(3),
        SpeedRampEasing::EaseInOut => {
            if c < 0.5 {
                4.0 * c * c * c
            } else {
                1.0 - (-2.0 * c + 2.0).powi(3) / 2.0
            }
        }
    }
}

fn sanitize_points(points: &[SpeedRampPoint]) -> Vec<SpeedRampPoint> {
    let mut clean: Vec<SpeedRampPoint> = points
        .iter()
        .filter(|p| p.normalized_time.is_finite() && p.speed.is_finite())
        .map(|p| SpeedRampPoint {
            normalized_time: p.normalized_time.clamp(0.0, 1.0),
            speed: p.speed.clamp(0.15, 6.0),
            easing: p.easing,
        })
        .collect();
    clean.sort_by(|a, b| a.normalized_time.total_cmp(&b.normalized_time));
    clean
}

/// Evaluate instantaneous speed multiplier at normalized clip progress [0..1].
pub fn evaluate_speed_at_normalized_time(config: Option<&SpeedRampConfig>, t: f64) -> f64 {
    let Some(cfg) = config else {
        return 1.0;
    };
    if !cfg.enabled || cfg.points.len() < 2 {
        return 1.0;
    }
    let pts = sanitize_points(&cfg.points);
    if pts.is_empty() {
        return 1.0;
    }
    let clamped_t = if t.is_finite() { t.clamp(0.0, 1.0) } else { 0.0 };
    if clamped_t <= pts[0].normalized_time {
        return pts[0].speed;
    }
    if clamped_t >= pts[pts.len() - 1].normalized_time {
        return pts[pts.len() - 1].speed;
    }
    for i in 0..(pts.len() - 1) {
        let p0 = &pts[i];
        let p1 = &pts[i + 1];
        if clamped_t >= p0.normalized_time && clamped_t <= p1.normalized_time {
            let span = (p1.normalized_time - p0.normalized_time).max(1e-6);
            let local = (clamped_t - p0.normalized_time) / span;
            let eased = eval_ease(local, p0.easing);
            return (p0.speed + (p1.speed - p0.speed) * eased).clamp(0.15, 6.0);
        }
    }
    1.0
}

/// Integrate the speed ramp curve over `[0..localFrame]` to compute the exact source frame offset.
pub fn map_timeline_frame_to_source_frame(
    local_frame: i64,
    duration_frames: i64,
    base_speed: f64,
    ramp: Option<&SpeedRampConfig>,
) -> f64 {
    if duration_frames <= 1 || local_frame <= 0 {
        return 0.0;
    }
    let safe_base = if base_speed.is_finite() {
        base_speed.clamp(0.1, 8.0)
    } else {
        1.0
    };
    let clamped_local = local_frame.min(duration_frames) as f64;
    let Some(cfg) = ramp else {
        return clamped_local * safe_base;
    };
    if !cfg.enabled || cfg.points.len() < 2 {
        return clamped_local * safe_base;
    }

    let steps = 48usize;
    let target_norm = (clamped_local / (duration_frames as f64)).clamp(0.0, 1.0);
    let dt = target_norm / (steps as f64);
    let mut integral = 0.0f64;
    let mut prev_s = evaluate_speed_at_normalized_time(Some(cfg), 0.0);
    for i in 1..=steps {
        let curr_t = dt * (i as f64);
        let curr_s = evaluate_speed_at_normalized_time(Some(cfg), curr_t);
        integral += 0.5 * (prev_s + curr_s) * dt;
        prev_s = curr_s;
    }
    integral * (duration_frames as f64) * safe_base
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hero_moment_slows_middle_and_monotonically_advances_source_frame() {
        let ramp = create_speed_ramp_from_preset(SpeedRampPresetId::HeroMoment);
        let mid_speed = evaluate_speed_at_normalized_time(Some(&ramp), 0.5);
        assert!(mid_speed < 0.6);
        let mut prev = -1.0;
        for f in 0..=90 {
            let src = map_timeline_frame_to_source_frame(f, 90, 1.0, Some(&ramp));
            assert!(src >= prev);
            prev = src;
        }
    }

    #[test]
    fn sanitizes_unsorted_nan_and_extreme_points() {
        let dirty = SpeedRampConfig {
            enabled: true,
            preset_id: SpeedRampPresetId::Custom,
            preserve_audio_pitch: true,
            points: vec![
                SpeedRampPoint { normalized_time: 1.5, speed: 99.0, easing: SpeedRampEasing::Linear },
                SpeedRampPoint { normalized_time: f64::NAN, speed: -5.0, easing: SpeedRampEasing::EaseInOut },
                SpeedRampPoint { normalized_time: 0.5, speed: f64::INFINITY, easing: SpeedRampEasing::EaseIn },
                SpeedRampPoint { normalized_time: 0.5, speed: 0.01, easing: SpeedRampEasing::EaseOut },
            ],
        };
        let s = evaluate_speed_at_normalized_time(Some(&dirty), 0.5);
        assert!(s.is_finite() && (0.15..=6.0).contains(&s));
        assert_eq!(map_timeline_frame_to_source_frame(0, 0, 1.0, Some(&dirty)), 0.0);
        assert_eq!(map_timeline_frame_to_source_frame(0, 1, 1.0, Some(&dirty)), 0.0);
    }
}
