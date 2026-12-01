//! Pure Audio Mixdown Planning (Overlapping Auto-Ducking, Anti-Click Fades, Speed Ramp Automation).
//! 1:1 Rust port of `src/core/audioMixPlan.ts`.

use crate::speed_ramp::{evaluate_speed_at_normalized_time, SpeedRampConfig};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct TimeWindow {
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GainAutomationPoint {
    pub time_sec: f64,
    pub gain: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackRatePoint {
    pub time_sec: f64,
    pub rate: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GainEnvelopeOptions {
    pub edge_fade_sec: f64,
    pub duck_level: f64,
    pub duck_ramp_sec: f64,
    pub bridge_gap_sec: f64,
}

impl Default for GainEnvelopeOptions {
    fn default() -> Self {
        Self {
            edge_fade_sec: 0.012,
            duck_level: 0.316, // -10 dB
            duck_ramp_sec: 0.14,
            bridge_gap_sec: 0.16,
        }
    }
}

/// Sort and merge overlapping, unsorted, or closely adjacent dialogue windows.
pub fn merge_overlapping_windows(windows: &[TimeWindow], bridge_gap_sec: f64) -> Vec<TimeWindow> {
    let mut valid: Vec<TimeWindow> = windows
        .iter()
        .copied()
        .filter(|w| w.start.is_finite() && w.end.is_finite() && w.end > w.start)
        .collect();
    if valid.is_empty() {
        return Vec::new();
    }
    valid.sort_by(|a, b| a.start.total_cmp(&b.start));
    let gap = bridge_gap_sec.max(0.0);
    let mut merged: Vec<TimeWindow> = vec![valid[0]];
    for curr in valid.into_iter().skip(1) {
        let prev = merged.last_mut().expect("non-empty");
        if curr.start <= prev.end + gap {
            if curr.end > prev.end {
                prev.end = curr.end;
            }
        } else {
            merged.push(curr);
        }
    }
    merged
}

/// Build a strictly monotonic, click-free gain automation envelope for an audio clip.
pub fn build_clip_gain_envelope(
    clip_start_sec: f64,
    clip_end_sec: f64,
    base_gain: f64,
    dialogue_windows: &[TimeWindow],
    auto_duck: bool,
    options: GainEnvelopeOptions,
) -> Vec<GainAutomationPoint> {
    if !clip_start_sec.is_finite()
        || !clip_end_sec.is_finite()
        || clip_end_sec <= clip_start_sec
    {
        return Vec::new();
    }

    let safe_base = if base_gain.is_finite() {
        base_gain.clamp(0.0, 4.0)
    } else {
        1.0
    };
    let duration = clip_end_sec - clip_start_sec;
    let fade = options.edge_fade_sec.min(duration * 0.25).max(0.0);
    let duck_gain = safe_base * options.duck_level.clamp(0.05, 1.0);

    let mut raw: Vec<GainAutomationPoint> = vec![
        GainAutomationPoint {
            time_sec: clip_start_sec,
            gain: 0.0001,
        },
        GainAutomationPoint {
            time_sec: clip_start_sec + fade,
            gain: safe_base,
        },
    ];

    if auto_duck && !dialogue_windows.is_empty() {
        let merged = merge_overlapping_windows(dialogue_windows, options.bridge_gap_sec);
        let safe_in = clip_start_sec + fade;
        let safe_out = (clip_end_sec - fade).max(safe_in);

        for win in merged {
            if win.end <= safe_in || win.start >= safe_out {
                continue;
            }
            let d_start = win.start.max(safe_in);
            let d_end = win.end.min(safe_out);
            let ramp = options.duck_ramp_sec.min((d_end - d_start) * 0.4).max(0.004);
            let attack_start = (d_start - ramp).max(safe_in);
            let release_end = (d_end + ramp).min(safe_out);

            raw.push(GainAutomationPoint {
                time_sec: attack_start,
                gain: safe_base,
            });
            raw.push(GainAutomationPoint {
                time_sec: d_start,
                gain: duck_gain,
            });
            raw.push(GainAutomationPoint {
                time_sec: d_end,
                gain: duck_gain,
            });
            raw.push(GainAutomationPoint {
                time_sec: release_end,
                gain: safe_base,
            });
        }
    }

    raw.push(GainAutomationPoint {
        time_sec: (clip_end_sec - fade).max(clip_start_sec),
        gain: safe_base,
    });
    raw.push(GainAutomationPoint {
        time_sec: clip_end_sec,
        gain: 0.0001,
    });

    raw.sort_by(|a, b| a.time_sec.total_cmp(&b.time_sec));

    // Deduplicate identical timestamps while preserving start/end fades and deepest ducking
    let mut deduped: Vec<GainAutomationPoint> = Vec::with_capacity(raw.len());
    for pt in raw {
        if let Some(last) = deduped.last_mut() {
            if (pt.time_sec - last.time_sec).abs() < 1e-6 {
                last.gain = last.gain.min(pt.gain);
                continue;
            }
        }
        deduped.push(pt);
    }
    deduped
}

/// Evaluate gain at any timeline time `t_sec` from a sorted `GainAutomationPoint` slice.
pub fn sample_gain_envelope(envelope: &[GainAutomationPoint], t_sec: f64) -> f64 {
    if envelope.is_empty() {
        return 1.0;
    }
    if t_sec <= envelope[0].time_sec {
        return envelope[0].gain;
    }
    let last = envelope[envelope.len() - 1];
    if t_sec >= last.time_sec {
        return last.gain;
    }
    for i in 0..(envelope.len() - 1) {
        let a = envelope[i];
        let b = envelope[i + 1];
        if t_sec >= a.time_sec && t_sec <= b.time_sec {
            let span = (b.time_sec - a.time_sec).max(1e-9);
            let u = (t_sec - a.time_sec) / span;
            return a.gain + (b.gain - a.gain) * u;
        }
    }
    last.gain
}

/// Sample a clip's speed ramp into bounded playbackRate automation points.
pub fn build_speed_ramp_audio_automation(
    clip_start_sec: f64,
    clip_end_sec: f64,
    base_speed: f64,
    ramp: Option<&SpeedRampConfig>,
    segments: usize,
) -> Vec<PlaybackRatePoint> {
    if !clip_start_sec.is_finite()
        || !clip_end_sec.is_finite()
        || clip_end_sec <= clip_start_sec
    {
        return Vec::new();
    }
    let safe_base = if base_speed.is_finite() {
        base_speed.clamp(0.25, 4.0)
    } else {
        1.0
    };
    let Some(cfg) = ramp else {
        return vec![PlaybackRatePoint {
            time_sec: clip_start_sec,
            rate: safe_base,
        }];
    };
    if !cfg.enabled || cfg.points.len() < 2 {
        return vec![PlaybackRatePoint {
            time_sec: clip_start_sec,
            rate: safe_base,
        }];
    }
    let count = segments.clamp(4, 128);
    let dur = clip_end_sec - clip_start_sec;
    let mut out = Vec::with_capacity(count + 1);
    for i in 0..=count {
        let u = i as f64 / count as f64;
        let speed = evaluate_speed_at_normalized_time(Some(cfg), u);
        out.push(PlaybackRatePoint {
            time_sec: clip_start_sec + u * dur,
            rate: (safe_base * speed).clamp(0.25, 4.0),
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::speed_ramp::{create_speed_ramp_from_preset, SpeedRampPresetId};

    #[test]
    fn merges_overlapping_and_adjacent_dialogue_windows() {
        let merged = merge_overlapping_windows(
            &[
                TimeWindow { start: 4.0, end: 6.0 },
                TimeWindow { start: 1.0, end: 2.5 },
                TimeWindow { start: 2.2, end: 3.1 },
                TimeWindow { start: 3.2, end: 3.9 },
                TimeWindow { start: 8.0, end: 9.5 },
            ],
            0.16,
        );
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].start, 1.0);
        assert_eq!(merged[0].end, 6.0);
        assert_eq!(merged[1].start, 8.0);
        assert_eq!(merged[1].end, 9.5);
    }

    #[test]
    fn gain_envelope_is_monotonic_with_edge_fades_and_ducking() {
        let pts = build_clip_gain_envelope(
            0.0,
            10.0,
            1.0,
            &[
                TimeWindow { start: 2.0, end: 4.0 },
                TimeWindow { start: 3.5, end: 5.5 },
            ],
            true,
            GainEnvelopeOptions::default(),
        );
        assert!(pts.len() >= 6);
        assert!(pts[0].gain <= 0.001);
        assert!(pts.last().unwrap().gain <= 0.001);
        for w in pts.windows(2) {
            assert!(w[1].time_sec >= w[0].time_sec);
        }
        assert!(pts.iter().any(|p| p.time_sec > 2.0 && p.time_sec < 5.5 && p.gain < 0.4));
    }

    #[test]
    fn speed_ramp_audio_automation_matches_hero_curve() {
        let hero = create_speed_ramp_from_preset(SpeedRampPresetId::HeroMoment);
        let pts = build_speed_ramp_audio_automation(2.0, 6.0, 1.0, Some(&hero), 16);
        assert_eq!(pts.len(), 17);
        assert_eq!(pts[0].time_sec, 2.0);
        assert_eq!(pts[16].time_sec, 6.0);
        assert!(pts[8].rate < 0.6);
        assert!(pts.iter().all(|p| (0.25..=4.0).contains(&p.rate)));
    }
}
