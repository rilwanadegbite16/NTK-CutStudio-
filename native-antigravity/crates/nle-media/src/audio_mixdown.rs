//! Deterministic 48kHz stereo offline PCM audio mixdown engine.
//! Applies `nle_core::audio_mix_plan` (overlapping auto-ducking, 12ms anti-click edge fades,
//! speed-ramp playbackRate resampling), 3-band biquad EQ + high-pass filter, soft-knee compressor,
//! master limiter, and standard RIFF/WAV PCM16 encoding.

use nle_core::{
    build_clip_gain_envelope, build_speed_ramp_audio_automation, sample_gain_envelope,
    ClipAudioSettings, GainEnvelopeOptions, RoutingBus, SpeedRampConfig, TimeWindow,
};
use std::f64::consts::PI;

#[derive(Debug, Clone)]
pub struct StereoPcmBuffer {
    pub sample_rate: u32,
    /// Interleaved stereo f32 samples `[L0, R0, L1, R1, ...]` in `[-1.0, 1.0]`.
    pub interleaved: Vec<f32>,
}

impl StereoPcmBuffer {
    pub fn silence(sample_rate: u32, duration_sec: f64) -> Self {
        let frames = ((duration_sec.max(0.0)) * sample_rate as f64).ceil() as usize;
        Self {
            sample_rate,
            interleaved: vec![0.0; frames * 2],
        }
    }

    pub fn frame_count(&self) -> usize {
        self.interleaved.len() / 2
    }

    pub fn peak_amplitude(&self) -> f32 {
        self.interleaved
            .iter()
            .fold(0.0f32, |acc, &s| acc.max(s.abs()))
    }
}

#[derive(Debug, Clone)]
pub struct AudioClipMixInput {
    pub clip_id: String,
    pub start_sec: f64,
    pub end_sec: f64,
    pub base_speed: f64,
    pub speed_ramp: Option<SpeedRampConfig>,
    pub settings: ClipAudioSettings,
    pub source_pcm: StereoPcmBuffer,
}

#[derive(Debug, Clone, Copy)]
struct BiquadState {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1_l: f64,
    z2_l: f64,
    z1_r: f64,
    z2_r: f64,
}

impl BiquadState {
    fn bypass() -> Self {
        Self {
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
            z1_l: 0.0,
            z2_l: 0.0,
            z1_r: 0.0,
            z2_r: 0.0,
        }
    }

    fn high_pass(sample_rate: f64, freq_hz: f64) -> Self {
        if freq_hz <= 5.0 || freq_hz >= sample_rate * 0.45 {
            return Self::bypass();
        }
        let w0 = 2.0 * PI * freq_hz / sample_rate;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / (2.0 * std::f64::consts::FRAC_1_SQRT_2);
        let a0 = 1.0 + alpha;
        Self {
            b0: ((1.0 + cos_w0) * 0.5) / a0,
            b1: -(1.0 + cos_w0) / a0,
            b2: ((1.0 + cos_w0) * 0.5) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
            z1_l: 0.0,
            z2_l: 0.0,
            z1_r: 0.0,
            z2_r: 0.0,
        }
    }

    fn peaking_eq(sample_rate: f64, freq_hz: f64, gain_db: f64, q: f64) -> Self {
        if gain_db.abs() < 0.05 {
            return Self::bypass();
        }
        let a = 10.0f64.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * freq_hz / sample_rate;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / (2.0 * q);
        let a0 = 1.0 + alpha / a;
        Self {
            b0: (1.0 + alpha * a) / a0,
            b1: (-2.0 * cos_w0) / a0,
            b2: (1.0 - alpha * a) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha / a) / a0,
            z1_l: 0.0,
            z2_l: 0.0,
            z1_r: 0.0,
            z2_r: 0.0,
        }
    }

    #[inline]
    fn process_stereo(&mut self, l: f64, r: f64) -> (f64, f64) {
        let out_l = self.b0 * l + self.z1_l;
        self.z1_l = self.b1 * l - self.a1 * out_l + self.z2_l;
        self.z2_l = self.b2 * l - self.a2 * out_l;

        let out_r = self.b0 * r + self.z1_r;
        self.z1_r = self.b1 * r - self.a1 * out_r + self.z2_r;
        self.z2_r = self.b2 * r - self.a2 * out_r;

        (out_l, out_r)
    }
}

/// Render all audio clips into a deterministic stereo mixdown buffer.
pub fn render_offline_audio_mixdown(
    clips: &[AudioClipMixInput],
    total_duration_sec: f64,
    sample_rate: u32,
    master_volume: f64,
    master_muted: bool,
) -> StereoPcmBuffer {
    let mut out = StereoPcmBuffer::silence(sample_rate, total_duration_sec);
    if master_muted || out.interleaved.is_empty() {
        return out;
    }

    // Collect dialogue windows so Music/SFX clips with `auto_duck` attenuate automatically.
    let dialogue_windows: Vec<TimeWindow> = clips
        .iter()
        .filter(|c| !c.settings.muted && c.settings.bus == RoutingBus::Dialogue && c.end_sec > c.start_sec)
        .map(|c| TimeWindow {
            start: c.start_sec,
            end: c.end_sec,
        })
        .collect();

    let total_frames = out.frame_count();
    let sr = sample_rate as f64;
    let master_gain = master_volume.clamp(0.0, 2.0);

    for clip in clips {
        if clip.settings.muted || clip.end_sec <= clip.start_sec || clip.source_pcm.frame_count() == 0 {
            continue;
        }
        let start_frame = (clip.start_sec.max(0.0) * sr).round() as usize;
        let end_frame = ((clip.end_sec.max(0.0) * sr).round() as usize).min(total_frames);
        if start_frame >= end_frame {
            continue;
        }

        let envelope = build_clip_gain_envelope(
            clip.start_sec,
            clip.end_sec,
            clip.settings.volume,
            &dialogue_windows,
            clip.settings.auto_duck && clip.settings.bus != RoutingBus::Dialogue,
            GainEnvelopeOptions::default(),
        );
        let rate_pts = build_speed_ramp_audio_automation(
            clip.start_sec,
            clip.end_sec,
            clip.base_speed,
            clip.speed_ramp.as_ref(),
            32,
        );

        let mut hp = BiquadState::high_pass(sr, clip.settings.high_pass_hz);
        let mut eq_lo = BiquadState::peaking_eq(sr, 120.0, clip.settings.eq_low_db, 0.8);
        let mut eq_mid = BiquadState::peaking_eq(sr, 1200.0, clip.settings.eq_mid_db, 1.0);
        let mut eq_hi = BiquadState::peaking_eq(sr, 6500.0, clip.settings.eq_high_db, 0.8);

        let pan = clip.settings.pan.clamp(-1.0, 1.0);
        let pan_l = ((1.0 - pan) * 0.5).sqrt();
        let pan_r = ((1.0 + pan) * 0.5).sqrt();

        let comp_thresh = 10.0f64.powf(clip.settings.compressor_threshold_db / 20.0);
        let comp_ratio = clip.settings.compressor_ratio.max(1.0);

        let src_frames = clip.source_pcm.frame_count();
        let src_sr_ratio = clip.source_pcm.sample_rate as f64 / sr;
        let mut src_pos = 0.0f64;

        for out_f in start_frame..end_frame {
            let t_sec = out_f as f64 / sr;
            let gain = sample_gain_envelope(&envelope, t_sec);

            // Linear interpolate stereo source sample at `src_pos`
            let idx0 = (src_pos.floor() as usize).min(src_frames - 1);
            let idx1 = (idx0 + 1).min(src_frames - 1);
            let frac = src_pos - src_pos.floor();

            let l0 = clip.source_pcm.interleaved[idx0 * 2] as f64;
            let r0 = clip.source_pcm.interleaved[idx0 * 2 + 1] as f64;
            let l1 = clip.source_pcm.interleaved[idx1 * 2] as f64;
            let r1 = clip.source_pcm.interleaved[idx1 * 2 + 1] as f64;

            let mut l = l0 + (l1 - l0) * frac;
            let mut r = r0 + (r1 - r0) * frac;

            // 4-stage DSP chain (HPF -> 3-band EQ -> Soft-Knee Compressor -> Envelope & Pan)
            (l, r) = hp.process_stereo(l, r);
            (l, r) = eq_lo.process_stereo(l, r);
            (l, r) = eq_mid.process_stereo(l, r);
            (l, r) = eq_hi.process_stereo(l, r);

            let peak = l.abs().max(r.abs());
            if peak > comp_thresh && peak > 1e-6 {
                let over = peak / comp_thresh;
                let compressed = over.powf(1.0 / comp_ratio) * comp_thresh;
                let comp_gain = compressed / peak;
                l *= comp_gain;
                r *= comp_gain;
            }

            out.interleaved[out_f * 2] += (l * gain * pan_l * master_gain) as f32;
            out.interleaved[out_f * 2 + 1] += (r * gain * pan_r * master_gain) as f32;

            // Advance source playhead using speed-ramp playback rate
            let rate = sample_rate_curve(&rate_pts, t_sec);
            src_pos += rate * src_sr_ratio;
            if src_pos >= src_frames as f64 {
                break;
            }
        }
    }

    // Gentle master bus soft-clipping limiter so multi-track sums never wrap/distort harshly
    for s in &mut out.interleaved {
        if s.abs() > 0.95 {
            *s = s.tanh();
        }
    }

    out
}

fn sample_rate_curve(pts: &[nle_core::PlaybackRatePoint], t_sec: f64) -> f64 {
    if pts.is_empty() {
        return 1.0;
    }
    if t_sec <= pts[0].time_sec {
        return pts[0].rate;
    }
    let last = pts[pts.len() - 1];
    if t_sec >= last.time_sec {
        return last.rate;
    }
    for w in pts.windows(2) {
        if t_sec >= w[0].time_sec && t_sec <= w[1].time_sec {
            let span = (w[1].time_sec - w[0].time_sec).max(1e-9);
            let u = (t_sec - w[0].time_sec) / span;
            return w[0].rate + (w[1].rate - w[0].rate) * u;
        }
    }
    last.rate
}

/// Encode a `StereoPcmBuffer` into a standard 16-bit PCM RIFF/WAV byte buffer.
pub fn encode_wav_pcm16(pcm: &StereoPcmBuffer) -> Vec<u8> {
    let channels: u16 = 2;
    let bits_per_sample: u16 = 16;
    let byte_rate: u32 = pcm.sample_rate * (channels as u32) * (bits_per_sample as u32 / 8);
    let block_align: u16 = channels * (bits_per_sample / 8);
    let data_bytes: u32 = (pcm.interleaved.len() * 2) as u32;
    let riff_size: u32 = 36 + data_bytes;

    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes()); // PCM fmt chunk size
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM format = 1
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&pcm.sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bits_per_sample.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());

    for &s in &pcm.interleaved {
        let clamped = s.clamp(-1.0, 1.0);
        let q = (clamped * 32767.0).round() as i16;
        out.extend_from_slice(&q.to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine_buffer(sample_rate: u32, duration_sec: f64, freq_hz: f64, amp: f32) -> StereoPcmBuffer {
        let frames = (sample_rate as f64 * duration_sec).round() as usize;
        let mut interleaved = Vec::with_capacity(frames * 2);
        for i in 0..frames {
            let v = ((2.0 * PI * freq_hz * i as f64 / sample_rate as f64).sin() as f32) * amp;
            interleaved.push(v);
            interleaved.push(v);
        }
        StereoPcmBuffer {
            sample_rate,
            interleaved,
        }
    }

    #[test]
    fn offline_mixdown_ducks_music_during_dialogue_and_encodes_valid_wav() {
        let sr = 48_000;
        let music = AudioClipMixInput {
            clip_id: "music-1".into(),
            start_sec: 0.0,
            end_sec: 3.0,
            base_speed: 1.0,
            speed_ramp: None,
            settings: ClipAudioSettings {
                volume: 0.8,
                auto_duck: true,
                bus: RoutingBus::Music,
                ..Default::default()
            },
            source_pcm: sine_buffer(sr, 3.0, 440.0, 0.8),
        };
        let dialogue = AudioClipMixInput {
            clip_id: "dlg-1".into(),
            start_sec: 1.0,
            end_sec: 2.0,
            base_speed: 1.0,
            speed_ramp: None,
            settings: ClipAudioSettings {
                volume: 0.0, // silent dialogue marker so we measure music ducking directly
                bus: RoutingBus::Dialogue,
                ..Default::default()
            },
            source_pcm: sine_buffer(sr, 1.0, 220.0, 0.5),
        };

        let mixed = render_offline_audio_mixdown(&[music, dialogue], 3.0, sr, 1.0, false);
        assert_eq!(mixed.frame_count(), sr as usize * 3);

        // Compare RMS at 0.5s (unducked) vs 1.5s (ducked under dialogue)
        let rms_window = |start_sec: f64| -> f32 {
            let s0 = (start_sec * sr as f64) as usize;
            let s1 = s0 + 4800;
            let sum_sq: f32 = mixed.interleaved[s0 * 2..s1 * 2]
                .iter()
                .map(|x| x * x)
                .sum();
            (sum_sq / ((s1 - s0) * 2) as f32).sqrt()
        };
        let rms_unducked = rms_window(0.4);
        let rms_ducked = rms_window(1.4);
        assert!(
            rms_ducked < rms_unducked * 0.55,
            "expected music to duck strongly during dialogue: unducked={rms_unducked}, ducked={rms_ducked}"
        );

        let wav = encode_wav_pcm16(&mixed);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(wav.len(), 44 + mixed.interleaved.len() * 2);
    }
}
