//! Exact integer/frame rational time arithmetic (zero floating-point drift).
//! 1:1 Rust port of `src/core/rationalTime.ts`.

use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use thiserror::Error;

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum TimeError {
    #[error("rate must be positive and finite, got {0}")]
    InvalidRate(String),
    #[error("invalid timecode format: {0}")]
    InvalidTimecode(String),
}

fn default_rt_schema() -> String {
    "RationalTime.1".to_string()
}

fn default_tr_schema() -> String {
    "TimeRange.1".to_string()
}

/// Exact NTSC & integer frame rates supported natively without drift.
pub const NTSC_23_976: f64 = 24000.0 / 1001.0;
pub const NTSC_29_97: f64 = 30000.0 / 1001.0;
pub const NTSC_59_94: f64 = 60000.0 / 1001.0;
pub const AUDIO_RATE_48K: f64 = 48000.0;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RationalTime {
    #[serde(rename = "OTIO_SCHEMA", default = "default_rt_schema")]
    pub schema: String,
    pub value: i64,
    pub rate: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimeRange {
    #[serde(rename = "OTIO_SCHEMA", default = "default_tr_schema")]
    pub schema: String,
    pub start_time: RationalTime,
    pub duration: RationalTime,
}

/// Convert known NTSC float rates to exact rational (numerator, denominator).
pub fn rate_to_fraction(rate: f64) -> (i128, i128) {
    if !rate.is_finite() || rate <= 0.0 {
        return (30, 1);
    }
    if (rate - NTSC_23_976).abs() < 0.01 {
        return (24000, 1001);
    }
    if (rate - NTSC_29_97).abs() < 0.01 {
        return (30000, 1001);
    }
    if (rate - NTSC_59_94).abs() < 0.01 {
        return (60000, 1001);
    }
    if (rate - rate.round()).abs() < 1e-6 {
        return (rate.round() as i128, 1);
    }
    ((rate * 1000.0).round() as i128, 1000)
}

impl RationalTime {
    pub fn new(value: i64, rate: f64) -> Self {
        let safe_rate = if rate.is_finite() && rate > 0.0 {
            rate
        } else {
            30.0
        };
        Self {
            schema: default_rt_schema(),
            value,
            rate: safe_rate,
        }
    }

    pub fn zero(rate: f64) -> Self {
        Self::new(0, rate)
    }

    pub fn from_seconds(seconds: f64, rate: f64) -> Self {
        let safe_rate = if rate.is_finite() && rate > 0.0 {
            rate
        } else {
            30.0
        };
        if !seconds.is_finite() {
            return Self::zero(safe_rate);
        }
        let (num, den) = rate_to_fraction(safe_rate);
        let exact_frames = seconds * (num as f64) / (den as f64);
        Self::new(exact_frames.round() as i64, safe_rate)
    }

    pub fn from_timecode(tc: &str, rate: f64) -> Result<Self, TimeError> {
        if !rate.is_finite() || rate <= 0.0 {
            return Err(TimeError::InvalidRate(rate.to_string()));
        }
        let normalized = tc.trim().replace(';', ":");
        let parts: Vec<&str> = normalized.split(':').collect();
        if parts.len() != 4 {
            return Err(TimeError::InvalidTimecode(tc.to_string()));
        }
        let h: i64 = parts[0]
            .parse()
            .map_err(|_| TimeError::InvalidTimecode(tc.to_string()))?;
        let m: i64 = parts[1]
            .parse()
            .map_err(|_| TimeError::InvalidTimecode(tc.to_string()))?;
        let s: i64 = parts[2]
            .parse()
            .map_err(|_| TimeError::InvalidTimecode(tc.to_string()))?;
        let f: i64 = parts[3]
            .parse()
            .map_err(|_| TimeError::InvalidTimecode(tc.to_string()))?;
        let nominal = rate.round().max(1.0) as i64;
        if h < 0 || !(0..60).contains(&m) || !(0..60).contains(&s) || f < 0 || f >= nominal {
            return Err(TimeError::InvalidTimecode(tc.to_string()));
        }
        let total_frames = ((h * 3600 + m * 60 + s) * nominal) + f;
        Ok(Self::new(total_frames, rate))
    }

    /// Exact cross-rate rescaling using i128 arithmetic with half-away-from-zero rounding.
    pub fn rescale(&self, target_rate: f64) -> Self {
        if (self.rate - target_rate).abs() < 1e-6 {
            return Self::new(self.value, target_rate);
        }
        let (rn1, rd1) = rate_to_fraction(self.rate);
        let (rn2, rd2) = rate_to_fraction(target_rate);
        // target_val = (value * rd1 * rn2) / (rn1 * rd2)
        let num = (self.value as i128) * rd1 * rn2;
        let den = rn1 * rd2;
        if den == 0 {
            return Self::new(self.value, target_rate);
        }
        let sign = if (num < 0) ^ (den < 0) { -1 } else { 1 };
        let rounded = ((num.abs() * 2 + den.abs()) / (den.abs() * 2)) * sign;
        Self::new(rounded as i64, target_rate)
    }

    /// Exact cross-rate comparison via i128 cross-multiplication.
    pub fn cmp_exact(&self, other: &Self) -> Ordering {
        if (self.rate - other.rate).abs() < 1e-6 {
            return self.value.cmp(&other.value);
        }
        let (rn1, rd1) = rate_to_fraction(self.rate);
        let (rn2, rd2) = rate_to_fraction(other.rate);
        let lhs = (self.value as i128) * rd1 * rn2;
        let rhs = (other.value as i128) * rd2 * rn1;
        lhs.cmp(&rhs)
    }

    pub fn add(&self, other: &Self) -> Self {
        let b = other.rescale(self.rate);
        Self::new(self.value.saturating_add(b.value), self.rate)
    }

    pub fn sub(&self, other: &Self) -> Self {
        let b = other.rescale(self.rate);
        Self::new(self.value.saturating_sub(b.value), self.rate)
    }

    pub fn clamp(&self, min: &Self, max: &Self) -> Self {
        let lo = min.rescale(self.rate);
        let hi = max.rescale(self.rate);
        Self::new(self.value.clamp(lo.value, hi.value), self.rate)
    }

    pub fn to_seconds(&self) -> f64 {
        let (num, den) = rate_to_fraction(self.rate);
        (self.value as f64) * (den as f64) / (num as f64)
    }

    pub fn to_timecode(&self) -> String {
        let nominal = self.rate.round().max(1.0) as i64;
        let total = self.value.max(0);
        let frames = total % nominal;
        let total_secs = total / nominal;
        let secs = total_secs % 60;
        let mins = (total_secs / 60) % 60;
        let hours = total_secs / 3600;
        let is_drop = (self.rate - NTSC_29_97).abs() < 0.01 || (self.rate - NTSC_59_94).abs() < 0.01;
        let sep = if is_drop { ';' } else { ':' };
        format!("{hours:02}:{mins:02}:{secs:02}{sep}{frames:02}")
    }
}

impl TimeRange {
    pub fn new(start_time: RationalTime, duration: RationalTime) -> Self {
        let dur = duration.rescale(start_time.rate);
        Self {
            schema: default_tr_schema(),
            start_time,
            duration: RationalTime::new(dur.value.max(0), dur.rate),
        }
    }

    pub fn end_time_exclusive(&self) -> RationalTime {
        self.start_time.add(&self.duration)
    }

    pub fn contains(&self, t: &RationalTime) -> bool {
        let start_cmp = t.cmp_exact(&self.start_time);
        let end_cmp = t.cmp_exact(&self.end_time_exclusive());
        (start_cmp == Ordering::Greater || start_cmp == Ordering::Equal)
            && end_cmp == Ordering::Less
    }

    pub fn overlaps(&self, other: &Self) -> bool {
        let a_end = self.end_time_exclusive();
        let b_end = other.end_time_exclusive();
        self.start_time.cmp_exact(&b_end) == Ordering::Less
            && other.start_time.cmp_exact(&a_end) == Ordering::Less
    }

    pub fn intersection(&self, other: &Self) -> Option<Self> {
        if !self.overlaps(other) {
            return None;
        }
        let rate = self.start_time.rate;
        let a_start = self.start_time.value;
        let a_end = self.end_time_exclusive().value;
        let b_start = other.start_time.rescale(rate).value;
        let b_end = other.end_time_exclusive().rescale(rate).value;
        let start = a_start.max(b_start);
        let end = a_end.min(b_end);
        if end <= start {
            return None;
        }
        Some(Self::new(
            RationalTime::new(start, rate),
            RationalTime::new(end - start, rate),
        ))
    }

    pub fn trimmed(&self, delta_start: i64, delta_end: i64) -> Self {
        let rate = self.start_time.rate;
        let new_start = (self.start_time.value + delta_start).max(0);
        let old_end = self.end_time_exclusive().value;
        let new_end = (old_end + delta_end).max(new_start + 1);
        Self::new(
            RationalTime::new(new_start, rate),
            RationalTime::new(new_end - new_start, rate),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_10000_frame_zero_drift() {
        let mut cursor = RationalTime::zero(30.0);
        let step = RationalTime::new(1, 30.0);
        for _ in 0..10_000 {
            cursor = cursor.add(&step);
        }
        assert_eq!(cursor.value, 10_000);
        assert_eq!(cursor.to_timecode(), "00:05:33:10");
    }

    #[test]
    fn ntsc_cross_rate_equality_and_rescaling() {
        let a = RationalTime::new(24, NTSC_23_976);
        let b = RationalTime::new(30, NTSC_29_97);
        assert_eq!(a.cmp_exact(&b), Ordering::Equal);
        assert_eq!(a.rescale(NTSC_29_97).value, 30);

        let audio = RationalTime::new(48000, AUDIO_RATE_48K);
        assert_eq!(audio.rescale(30.0).value, 30);
    }

    #[test]
    fn serde_round_trip_owned_json() {
        let raw = r#"{"OTIO_SCHEMA":"RationalTime.1","value":120,"rate":29.97002997002997}"#;
        let parsed: RationalTime = serde_json::from_str(raw).expect("deserialize RationalTime");
        assert_eq!(parsed.value, 120);
        assert_eq!(parsed.schema, "RationalTime.1");
        let tc = parsed.to_timecode();
        assert_eq!(tc, "00:00:04;00");
        let reparsed = RationalTime::from_timecode(&tc, NTSC_29_97).expect("parse timecode");
        assert_eq!(reparsed.value, 120);
    }

    #[test]
    fn range_overlap_and_intersection() {
        let a = TimeRange::new(RationalTime::new(10, 30.0), RationalTime::new(50, 30.0));
        let b = TimeRange::new(RationalTime::new(40, 30.0), RationalTime::new(40, 30.0));
        assert!(a.overlaps(&b));
        let inter = a.intersection(&b).expect("overlap intersection");
        assert_eq!(inter.start_time.value, 40);
        assert_eq!(inter.duration.value, 20);
        assert!(a.contains(&RationalTime::new(10, 30.0)));
        assert!(!a.contains(&RationalTime::new(60, 30.0)));
    }
}
