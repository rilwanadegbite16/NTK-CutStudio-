//! Exact integer rational time math with zero floating-point drift.
//! Mirrors `src/core/rationalTime.ts` 1:1 for wire-compatible OTIO JSON interchange.

use serde::{Deserialize, Serialize};
use std::cmp::Ordering;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct RationalTime {
    #[serde(rename = "OTIO_SCHEMA", default = "default_rt_schema")]
    pub schema: &'static str,
    pub value: i64,
    pub rate: f64,
}

fn default_rt_schema() -> &'static str {
    "RationalTime.1"
}

fn rate_to_fraction(rate: f64) -> (i128, i128) {
    if rate.fract() == 0.0 && rate > 0.0 {
        return (rate as i128, 1);
    }
    if (rate - 23.976).abs() < 0.002 {
        return (24000, 1001);
    }
    if (rate - 29.97).abs() < 0.002 {
        return (30000, 1001);
    }
    if (rate - 59.94).abs() < 0.002 {
        return (60000, 1001);
    }
    let scaled = (rate * 1000.0).round() as i128;
    (scaled.max(1), 1000)
}

impl RationalTime {
    pub fn new(value: i64, rate: f64) -> Self {
        assert!(rate > 0.0 && rate.is_finite(), "rate must be positive");
        Self {
            schema: "RationalTime.1",
            value,
            rate,
        }
    }

    pub fn zero(rate: f64) -> Self {
        Self::new(0, rate)
    }

    pub fn rescaled_to(self, target_rate: f64) -> Self {
        if (self.rate - target_rate).abs() < f64::EPSILON {
            return Self::new(self.value, target_rate);
        }
        let (sn, sd) = rate_to_fraction(self.rate);
        let (dn, dd) = rate_to_fraction(target_rate);
        let num = (self.value as i128) * dn * sd;
        let den = dd * sn;
        let half = den / 2;
        let rounded = if num >= 0 {
            (num + half) / den
        } else {
            (num - half) / den
        };
        Self::new(rounded as i64, target_rate)
    }

    pub fn add(self, other: Self) -> Self {
        let rate = self.rate.max(other.rate);
        let a = self.rescaled_to(rate);
        let b = other.rescaled_to(rate);
        Self::new(a.value.saturating_add(b.value), rate)
    }

    pub fn sub(self, other: Self) -> Self {
        let rate = self.rate.max(other.rate);
        let a = self.rescaled_to(rate);
        let b = other.rescaled_to(rate);
        Self::new(a.value.saturating_sub(b.value), rate)
    }

    pub fn cmp_exact(self, other: Self) -> Ordering {
        let (an, ad) = rate_to_fraction(self.rate);
        let (bn, bd) = rate_to_fraction(other.rate);
        let lhs = (self.value as i128) * ad * bn;
        let rhs = (other.value as i128) * bd * an;
        lhs.cmp(&rhs)
    }

    pub fn to_seconds(self) -> f64 {
        (self.value as f64) / self.rate
    }

    pub fn to_timecode(self) -> String {
        let nominal = self.rate.round().max(1.0) as i64;
        let neg = self.value < 0;
        let total = self.value.abs();
        let frames = total % nominal;
        let total_sec = total / nominal;
        let secs = total_sec % 60;
        let total_min = total_sec / 60;
        let mins = total_min % 60;
        let hours = total_min / 60;
        if neg {
            format!("-{:02}:{:02}:{:02}:{:02}", hours, mins, secs, frames)
        } else {
            format!("{:02}:{:02}:{:02}:{:02}", hours, mins, secs, frames)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct TimeRange {
    #[serde(rename = "OTIO_SCHEMA", default = "default_tr_schema")]
    pub schema: &'static str,
    pub start_time: RationalTime,
    pub duration: RationalTime,
}

fn default_tr_schema() -> &'static str {
    "TimeRange.1"
}

impl TimeRange {
    pub fn new(start_time: RationalTime, duration: RationalTime) -> Self {
        let dur = duration.rescaled_to(start_time.rate);
        Self {
            schema: "TimeRange.1",
            start_time,
            duration: RationalTime::new(dur.value.max(0), start_time.rate),
        }
    }

    pub fn end_time_exclusive(self) -> RationalTime {
        self.start_time.add(self.duration)
    }

    pub fn overlaps(self, other: Self) -> bool {
        self.start_time.cmp_exact(other.end_time_exclusive()) == Ordering::Less
            && other.start_time.cmp_exact(self.end_time_exclusive()) == Ordering::Less
    }

    pub fn clamped(self, bounds: Self) -> Self {
        let rate = self.start_time.rate;
        let b_start = bounds.start_time.rescaled_to(rate).value;
        let b_end = bounds.end_time_exclusive().rescaled_to(rate).value;
        let s = self.start_time.value.clamp(b_start, b_end);
        let e = self.end_time_exclusive().value.clamp(s, b_end);
        Self::new(RationalTime::new(s, rate), RationalTime::new(e - s, rate))
    }

    pub fn trimmed(self, in_delta: i64, out_delta: i64, bounds: Option<Self>, min_dur: i64) -> Self {
        let rate = self.start_time.rate;
        let mut s = self.start_time.value + in_delta;
        let mut e = self.end_time_exclusive().value + out_delta;
        if let Some(b) = bounds {
            let bs = b.start_time.rescaled_to(rate).value;
            let be = b.end_time_exclusive().rescaled_to(rate).value;
            s = s.clamp(bs, be - min_dur);
            e = e.clamp(s + min_dur, be);
        }
        if e - s < min_dur {
            e = s + min_dur;
        }
        Self::new(RationalTime::new(s, rate), RationalTime::new((e - s).max(min_dur), rate))
    }
}
