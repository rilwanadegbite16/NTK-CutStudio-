//! Native Media Decoder / Encoder / Container Muxer traits + FFmpeg CLI backend.
//! Provides graceful structured errors when binaries/codecs are missing, plus a feature-gated
//! `ffmpeg-native` module for direct `libavformat`/`libavcodec` C-API bindings.

use crate::audio_mixdown::{encode_wav_pcm16, StereoPcmBuffer};
use crate::codec::{
    probe_ffmpeg_capabilities, resolve_native_export_plan, ExportContainer,
    ResolvedNativeExportPlan,
};
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum MediaError {
    #[error("required media tool '{0}' was not found on PATH")]
    ToolNotFound(String),
    #[error("no supported video/audio codec combination available for requested container")]
    NoSupportedCodec,
    #[error("invalid media parameters: {0}")]
    InvalidParams(String),
    #[error("media process '{tool}' exited with error: {stderr}")]
    ProcessFailed { tool: String, stderr: String },
    #[error("unexpected decoded frame byte length: expected {expected}, got {actual}")]
    FrameSizeMismatch { expected: usize, actual: usize },
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaProbeInfo {
    pub width: u32,
    pub height: u32,
    pub duration_sec: f64,
    pub fps: f64,
    pub has_audio: bool,
    pub codec_name: String,
}

#[derive(Debug, Clone)]
pub struct EncodeJobConfig {
    pub output_path: PathBuf,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub requested_container: ExportContainer,
    pub video_bitrate_kbps: u32,
    pub prefer_hardware: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOutputSummary {
    pub output_path: PathBuf,
    pub frame_count: usize,
    pub byte_size: u64,
    pub plan: ResolvedNativeExportPlan,
}

pub trait MediaDecoder {
    fn probe(&self, input_path: &Path) -> Result<MediaProbeInfo, MediaError>;
    fn decode_frame_rgba(
        &self,
        input_path: &Path,
        timestamp_sec: f64,
        width: u32,
        height: u32,
    ) -> Result<Vec<u8>, MediaError>;
}

pub trait MediaEncoder {
    fn encode_rgba_sequence(
        &self,
        config: &EncodeJobConfig,
        rgba_frames: &[Vec<u8>],
        audio: Option<&StereoPcmBuffer>,
    ) -> Result<ExportOutputSummary, MediaError>;
}

/// Real native backend backed by `ffmpeg` & `ffprobe` processes (zero C header build dependency).
#[derive(Debug, Clone)]
pub struct FfmpegCliBackend {
    pub ffmpeg_bin: String,
    pub ffprobe_bin: String,
}

impl Default for FfmpegCliBackend {
    fn default() -> Self {
        Self {
            ffmpeg_bin: "ffmpeg".to_string(),
            ffprobe_bin: "ffprobe".to_string(),
        }
    }
}

impl FfmpegCliBackend {
    pub fn is_available(&self) -> bool {
        Command::new(&self.ffmpeg_bin)
            .arg("-version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
}

impl MediaDecoder for FfmpegCliBackend {
    fn probe(&self, input_path: &Path) -> Result<MediaProbeInfo, MediaError> {
        let output = Command::new(&self.ffprobe_bin)
            .args([
                "-v",
                "error",
                "-print_format",
                "json",
                "-show_streams",
                "-show_format",
            ])
            .arg(input_path)
            .output()
            .map_err(|e| {
                if e.kind() == std::io::ErrorKind::NotFound {
                    MediaError::ToolNotFound(self.ffprobe_bin.clone())
                } else {
                    MediaError::Io(e)
                }
            })?;

        if !output.status.success() {
            return Err(MediaError::ProcessFailed {
                tool: self.ffprobe_bin.clone(),
                stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
            });
        }

        let json: serde_json::Value = serde_json::from_slice(&output.stdout)
            .map_err(|e| MediaError::InvalidParams(format!("ffprobe JSON parse failed: {e}")))?;

        let streams = json["streams"]
            .as_array()
            .ok_or_else(|| MediaError::InvalidParams("missing streams array".into()))?;
        let v_stream = streams
            .iter()
            .find(|s| s["codec_type"].as_str() == Some("video"))
            .ok_or_else(|| MediaError::InvalidParams("no video stream found".into()))?;
        let has_audio = streams
            .iter()
            .any(|s| s["codec_type"].as_str() == Some("audio"));

        let width = v_stream["width"].as_u64().unwrap_or(0) as u32;
        let height = v_stream["height"].as_u64().unwrap_or(0) as u32;
        let codec_name = v_stream["codec_name"]
            .as_str()
            .unwrap_or("unknown")
            .to_string();
        let duration_sec = json["format"]["duration"]
            .as_str()
            .and_then(|s| s.parse::<f64>().ok())
            .unwrap_or(0.0);

        let fps = v_stream["r_frame_rate"]
            .as_str()
            .and_then(parse_ratio)
            .unwrap_or(30.0);

        Ok(MediaProbeInfo {
            width,
            height,
            duration_sec,
            fps,
            has_audio,
            codec_name,
        })
    }

    fn decode_frame_rgba(
        &self,
        input_path: &Path,
        timestamp_sec: f64,
        width: u32,
        height: u32,
    ) -> Result<Vec<u8>, MediaError> {
        if width == 0 || height == 0 {
            return Err(MediaError::InvalidParams("width and height must be > 0".into()));
        }
        let ts = format!("{:.6}", timestamp_sec.max(0.0));
        let scale_arg = format!("scale={width}:{height}");
        let output = Command::new(&self.ffmpeg_bin)
            .args([
                "-v",
                "error",
                "-ss",
                &ts,
                "-i",
            ])
            .arg(input_path)
            .args([
                "-frames:v",
                "1",
                "-vf",
                &scale_arg,
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgba",
                "pipe:1",
            ])
            .output()
            .map_err(|e| {
                if e.kind() == std::io::ErrorKind::NotFound {
                    MediaError::ToolNotFound(self.ffmpeg_bin.clone())
                } else {
                    MediaError::Io(e)
                }
            })?;

        if !output.status.success() {
            return Err(MediaError::ProcessFailed {
                tool: self.ffmpeg_bin.clone(),
                stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
            });
        }
        let expected = (width as usize) * (height as usize) * 4;
        if output.stdout.len() != expected {
            return Err(MediaError::FrameSizeMismatch {
                expected,
                actual: output.stdout.len(),
            });
        }
        Ok(output.stdout)
    }
}

impl MediaEncoder for FfmpegCliBackend {
    fn encode_rgba_sequence(
        &self,
        config: &EncodeJobConfig,
        rgba_frames: &[Vec<u8>],
        audio: Option<&StereoPcmBuffer>,
    ) -> Result<ExportOutputSummary, MediaError> {
        if config.width == 0 || config.height == 0 || rgba_frames.is_empty() {
            return Err(MediaError::InvalidParams(
                "encode requires non-zero dimensions and at least 1 RGBA frame".into(),
            ));
        }
        let expected_len = (config.width as usize) * (config.height as usize) * 4;
        for frame in rgba_frames {
            if frame.len() != expected_len {
                return Err(MediaError::FrameSizeMismatch {
                    expected: expected_len,
                    actual: frame.len(),
                });
            }
        }

        let caps = probe_ffmpeg_capabilities(&self.ffmpeg_bin)
            .ok_or_else(|| MediaError::ToolNotFound(self.ffmpeg_bin.clone()))?;
        let plan = resolve_native_export_plan(
            config.requested_container,
            &caps,
            audio.is_some(),
            config.prefer_hardware,
        )
        .ok_or(MediaError::NoSupportedCodec)?;

        // Write optional mixed audio to a temporary WAV file alongside output
        let temp_wav = if let (Some(pcm), Some(_)) = (audio, &plan.audio_encoder) {
            let p = std::env::temp_dir().join(format!(
                "ntk-mixdown-{}.wav",
                std::process::id()
            ));
            std::fs::write(&p, encode_wav_pcm16(pcm))?;
            Some(p)
        } else {
            None
        };

        let mut output_path = config.output_path.clone();
        output_path.set_extension(&plan.file_extension);

        let size_arg = format!("{}x{}", config.width, config.height);
        let fps_arg = format!("{:.3}", config.fps.max(1.0));
        let bitrate_arg = format!("{}k", config.video_bitrate_kbps.max(250));

        let mut cmd = Command::new(&self.ffmpeg_bin);
        cmd.args([
            "-y",
            "-v",
            "error",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "-s",
            &size_arg,
            "-r",
            &fps_arg,
            "-i",
            "pipe:0",
        ]);
        if let Some(wav_path) = &temp_wav {
            cmd.arg("-i").arg(wav_path);
        }
        cmd.args([
            "-c:v",
            &plan.video_encoder,
            "-b:v",
            &bitrate_arg,
            "-pix_fmt",
            "yuv420p",
        ]);
        if let Some(a_enc) = &plan.audio_encoder {
            cmd.args(["-c:a", a_enc, "-b:a", "192k", "-shortest"]);
        } else {
            cmd.arg("-an");
        }
        if plan.resolved_container == ExportContainer::Mp4 {
            cmd.args(["-movflags", "+faststart"]);
        }
        cmd.arg(&output_path);

        cmd.stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());

        let mut child = cmd.spawn().map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                MediaError::ToolNotFound(self.ffmpeg_bin.clone())
            } else {
                MediaError::Io(e)
            }
        })?;

        if let Some(mut stdin) = child.stdin.take() {
            for frame in rgba_frames {
                stdin.write_all(frame)?;
            }
        }

        let out = child.wait_with_output()?;
        if let Some(wav_path) = temp_wav {
            let _ = std::fs::remove_file(wav_path);
        }

        if !out.status.success() {
            return Err(MediaError::ProcessFailed {
                tool: self.ffmpeg_bin.clone(),
                stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
            });
        }

        let byte_size = std::fs::metadata(&output_path)?.len();
        Ok(ExportOutputSummary {
            output_path,
            frame_count: rgba_frames.len(),
            byte_size,
            plan,
        })
    }
}

fn parse_ratio(r: &str) -> Option<f64> {
    if let Some((n, d)) = r.split_once('/') {
        let num = n.parse::<f64>().ok()?;
        let den = d.parse::<f64>().ok()?;
        if den > 0.0 {
            return Some(num / den);
        }
    }
    r.parse::<f64>().ok()
}

/// Optional direct `libavformat`/`libavcodec` C-API adapter hook (enable with `--features ffmpeg-native`).
#[cfg(feature = "ffmpeg-native")]
pub mod native_c_api {
    use super::*;

    /// Placeholder entry point for zero-copy `ffmpeg-next` + hardware surface (`CVPixelBuffer`/DMA-BUF/D3D11)
    /// decoding when linking native `libav*` C libraries directly into desktop/mobile binaries.
    pub fn describe_native_c_api_requirements() -> &'static str {
        "Direct libavformat/libavcodec C-API integration enabled via `ffmpeg-native` feature flag; bind `ffmpeg-next` + platform HW surface handles (VAAPI/NVDEC/VideoToolbox/D3D11VA/MediaCodec)."
    }
}
