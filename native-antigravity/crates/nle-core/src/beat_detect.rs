//! Audio Beat & Transient Marker Detector.
//! 1:1 Rust port of `src/core/beatDetect.ts`.

use crate::otio_model::OtioMarker;
use crate::rational_time::{RationalTime, TimeRange};
use serde_json::json;
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq)]
pub struct BeatDetectionResult {
    pub markers: Vec<OtioMarker>,
    pub estimated_bpm: u32,
    pub beat_frames: Vec<i64>,
}

/// Detect rhythmic beats from normalized waveform peaks in [0..1].
pub fn detect_beat_markers_from_peaks(
    peaks: &[f32],
    start_frame: i64,
    duration_frames: i64,
    fps: f64,
    sensitivity: f64,
) -> BeatDetectionResult {
    if peaks.len() < 4 || duration_frames <= 0 || !fps.is_finite() || fps <= 0.0 {
        return BeatDetectionResult {
            markers: Vec::new(),
            estimated_bpm: 0,
            beat_frames: Vec::new(),
        };
    }

    let safe_start = start_frame.max(0);
    let safe_sens = if sensitivity.is_finite() {
        sensitivity.clamp(0.1, 1.0)
    } else {
        0.65
    };
    let n = peaks.len();

    let mut clean = vec![0.0f32; n];
    let mut max_peak = 0.0f32;
    for (i, &v) in peaks.iter().enumerate() {
        let p = if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 };
        clean[i] = p;
        if p > max_peak {
            max_peak = p;
        }
    }
    if max_peak < 0.005 {
        return BeatDetectionResult {
            markers: Vec::new(),
            estimated_bpm: 0,
            beat_frames: Vec::new(),
        };
    }

    let mut flux = vec![0.0f32; n];
    for i in 1..n {
        let diff = clean[i] - clean[i - 1];
        flux[i] = if diff > 0.0 { diff } else { 0.0 };
    }

    let win = (n / 12).clamp(2, 8);
    let thresh_mult = (1.85 - safe_sens * 0.75) as f32;
    let min_interval = ((fps * 0.28).round() as i64).max(4);

    let mut beat_frames = Vec::new();
    let mut last_beat = -min_interval;

    for i in 1..(n - 1) {
        let lo = i.saturating_sub(win);
        let hi = (i + win).min(n - 1);
        let mut local_sum = 0.0f32;
        let mut count = 0usize;
        for &v in &flux[lo..=hi] {
            local_sum += v;
            count += 1;
        }
        let local_mean = if count > 0 { local_sum / count as f32 } else { 0.0 };
        let is_peak = flux[i] >= flux[i - 1] && flux[i] >= flux[i + 1];
        let above_thresh = flux[i] > (local_mean * thresh_mult).max(0.035);

        if is_peak && above_thresh {
            let frame_offset = ((i as f64 / n as f64) * duration_frames as f64).round() as i64;
            let abs_frame = safe_start + frame_offset;
            if abs_frame - last_beat >= min_interval {
                beat_frames.push(abs_frame);
                last_beat = abs_frame;
            }
        }
    }

    if beat_frames.len() < 2 && max_peak >= 0.05 && duration_frames >= (fps * 1.2).round() as i64 {
        let step = ((fps * 0.5).round() as i64).max(8);
        let mut f = safe_start;
        while f < safe_start + duration_frames {
            beat_frames.push(f);
            f += step;
        }
    }

    let estimated_bpm = estimate_bpm_from_frames(&beat_frames, fps);
    let markers = beat_frames
        .iter()
        .enumerate()
        .map(|(idx, &frame)| {
            let mut metadata = BTreeMap::new();
            metadata.insert("isBeat".into(), json!(true));
            metadata.insert("beatIndex".into(), json!(idx + 1));
            metadata.insert("estimatedBpm".into(), json!(estimated_bpm));
            OtioMarker {
                schema: "Marker.2".to_string(),
                id: format!("beat-marker-{frame}-{idx}"),
                name: format!("Beat {}", idx + 1),
                color: "CYAN".to_string(),
                marked_range: TimeRange::new(
                    RationalTime::new(frame, fps),
                    RationalTime::new(1, fps),
                ),
                metadata,
            }
        })
        .collect();

    BeatDetectionResult {
        markers,
        estimated_bpm,
        beat_frames,
    }
}

/// Detect beats directly from decoded mono f32 PCM samples.
pub fn detect_beat_markers_from_pcm(
    samples: &[f32],
    sample_rate: u32,
    start_frame: i64,
    fps: f64,
    sensitivity: f64,
) -> BeatDetectionResult {
    if samples.is_empty() || sample_rate == 0 || !fps.is_finite() || fps <= 0.0 {
        return BeatDetectionResult {
            markers: Vec::new(),
            estimated_bpm: 0,
            beat_frames: Vec::new(),
        };
    }

    let hop = ((sample_rate as f64 * 0.02).round() as usize).max(256);
    let bucket_count = (samples.len() / hop).max(4);
    let mut peaks = vec![0.0f32; bucket_count];
    let mut max_rms = 0.0f32;

    for b in 0..bucket_count {
        let start = b * hop;
        let end = (start + hop).min(samples.len());
        if start >= end {
            continue;
        }
        let mut sum_sq = 0.0f64;
        for &s in &samples[start..end] {
            let clean_s = if s.is_finite() { s as f64 } else { 0.0 };
            sum_sq += clean_s * clean_s;
        }
        let rms = (sum_sq / (end - start) as f64).sqrt() as f32;
        peaks[b] = rms;
        if rms > max_rms {
            max_rms = rms;
        }
    }

    if max_rms < 1e-4 {
        return BeatDetectionResult {
            markers: Vec::new(),
            estimated_bpm: 0,
            beat_frames: Vec::new(),
        };
    }

    for p in &mut peaks {
        *p /= max_rms;
    }

    let duration_frames = ((samples.len() as f64 / sample_rate as f64) * fps)
        .round()
        .max(1.0) as i64;
    detect_beat_markers_from_peaks(&peaks, start_frame, duration_frames, fps, sensitivity)
}

fn estimate_bpm_from_frames(beat_frames: &[i64], fps: f64) -> u32 {
    if beat_frames.len() < 2 || fps <= 0.0 {
        return 120;
    }
    let mut intervals: Vec<i64> = beat_frames
        .windows(2)
        .map(|w| w[1] - w[0])
        .filter(|&d| d > 0)
        .collect();
    if intervals.is_empty() {
        return 120;
    }
    intervals.sort_unstable();
    let median_frames = intervals[intervals.len() / 2] as f64;
    let sec_per_beat = median_frames / fps;
    let mut bpm = 60.0 / sec_per_beat.max(0.15);
    while bpm < 70.0 {
        bpm *= 2.0;
    }
    while bpm > 180.0 {
        bpm /= 2.0;
    }
    bpm.round() as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silent_audio_produces_zero_beats() {
        let silent = vec![0.0f32; 160];
        assert!(detect_beat_markers_from_peaks(&silent, 0, 300, 30.0, 0.65).beat_frames.is_empty());

        let silent_pcm = vec![0.0f32; 48000 * 2];
        assert!(detect_beat_markers_from_pcm(&silent_pcm, 48000, -10, 30.0, 0.65).beat_frames.is_empty());
    }

    #[test]
    fn detects_regular_120_bpm_pulses() {
        // 4 seconds at 120 BPM = 8 beats (every 0.5s = 15 frames at 30fps)
        let mut peaks = vec![0.1f32; 200];
        for b in 0..8 {
            let idx = b * 25 + 2;
            if idx < peaks.len() {
                peaks[idx] = 0.95;
            }
        }
        let res = detect_beat_markers_from_peaks(&peaks, 0, 120, 30.0, 0.7);
        assert!(res.beat_frames.len() >= 6);
        assert!((110..=130).contains(&res.estimated_bpm));
    }
}
