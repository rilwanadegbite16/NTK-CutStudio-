//! Native codec & container capability negotiation and hardware acceleration probing.
//! Mirrors `src/core/codecNegotiation.ts` for native FFmpeg / OS hardware encoders.

use serde::{Deserialize, Serialize};
use std::process::Command;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportContainer {
    Mp4,
    Webm,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum HardwareAccelBackend {
    VideoToolbox,
    Nvenc,
    D3d11va,
    Vaapi,
    MediaCodec,
    Software,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeCodecSupportMatrix {
    pub has_h264: bool,
    pub has_vp9: bool,
    pub has_vp8: bool,
    pub has_aac: bool,
    pub has_opus: bool,
    pub hw_accel_candidates: Vec<HardwareAccelBackend>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedNativeExportPlan {
    pub requested_container: ExportContainer,
    pub resolved_container: ExportContainer,
    pub video_encoder: String,
    pub video_codec_label: String,
    pub audio_encoder: Option<String>,
    pub audio_codec_label: String,
    pub hw_accel: HardwareAccelBackend,
    pub file_extension: String,
    pub fallback_occurred: bool,
    pub fallback_reason: Option<String>,
}

/// Probe installed `ffmpeg` encoder list to construct an accurate `NativeCodecSupportMatrix`.
pub fn probe_ffmpeg_capabilities(ffmpeg_bin: &str) -> Option<NativeCodecSupportMatrix> {
    let output = Command::new(ffmpeg_bin)
        .args(["-hide_banner", "-encoders"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut matrix = NativeCodecSupportMatrix {
        has_h264: stdout.contains("libx264")
            || stdout.contains("h264_nvenc")
            || stdout.contains("h264_vaapi")
            || stdout.contains("h264_videotoolbox"),
        has_vp9: stdout.contains("libvpx-vp9") || stdout.contains("vp9_vaapi"),
        has_vp8: stdout.contains("libvpx "),
        has_aac: stdout.contains(" aac "),
        has_opus: stdout.contains("libopus") || stdout.contains(" opus "),
        hw_accel_candidates: Vec::new(),
    };

    if stdout.contains("h264_videotoolbox") {
        matrix.hw_accel_candidates.push(HardwareAccelBackend::VideoToolbox);
    }
    if stdout.contains("h264_nvenc") {
        matrix.hw_accel_candidates.push(HardwareAccelBackend::Nvenc);
    }
    if stdout.contains("h264_vaapi") {
        matrix.hw_accel_candidates.push(HardwareAccelBackend::Vaapi);
    }
    if stdout.contains("h264_mediacodec") {
        matrix.hw_accel_candidates.push(HardwareAccelBackend::MediaCodec);
    }
    matrix.hw_accel_candidates.push(HardwareAccelBackend::Software);
    Some(matrix)
}

/// Deterministically resolve container, video encoder, audio encoder, and fallback explanation.
/// Matches the exact fallback contract of `src/core/codecNegotiation.ts`.
pub fn resolve_native_export_plan(
    requested: ExportContainer,
    support: &NativeCodecSupportMatrix,
    include_audio: bool,
    prefer_hardware: bool,
) -> Option<ResolvedNativeExportPlan> {
    let hw = if prefer_hardware {
        support
            .hw_accel_candidates
            .iter()
            .copied()
            .find(|b| *b != HardwareAccelBackend::Software)
            .unwrap_or(HardwareAccelBackend::Software)
    } else {
        HardwareAccelBackend::Software
    };

    let h264_enc = |backend: HardwareAccelBackend| -> (&'static str, &'static str) {
        match backend {
            HardwareAccelBackend::VideoToolbox => ("h264_videotoolbox", "H.264 (VideoToolbox)"),
            HardwareAccelBackend::Nvenc => ("h264_nvenc", "H.264 (NVENC)"),
            HardwareAccelBackend::Vaapi => ("h264_vaapi", "H.264 (VAAPI)"),
            HardwareAccelBackend::MediaCodec => ("h264_mediacodec", "H.264 (MediaCodec)"),
            HardwareAccelBackend::D3d11va | HardwareAccelBackend::Software => {
                ("libx264", "H.264 (libx264)")
            }
        }
    };

    let webm_vid = || -> Option<(&'static str, &'static str)> {
        if support.has_vp9 {
            Some(("libvpx-vp9", "VP9 (libvpx-vp9)"))
        } else if support.has_vp8 {
            Some(("libvpx", "VP8 (libvpx)"))
        } else {
            None
        }
    };

    let aac_ok = include_audio && support.has_aac;
    let opus_ok = include_audio && support.has_opus;

    match requested {
        ExportContainer::Mp4 => {
            if support.has_h264 && (aac_ok || !include_audio) {
                let (v_enc, v_lbl) = h264_enc(hw);
                return Some(ResolvedNativeExportPlan {
                    requested_container: requested,
                    resolved_container: ExportContainer::Mp4,
                    video_encoder: v_enc.into(),
                    video_codec_label: v_lbl.into(),
                    audio_encoder: if include_audio { Some("aac".into()) } else { None },
                    audio_codec_label: if include_audio {
                        "AAC".into()
                    } else {
                        "Muted (Timeline)".into()
                    },
                    hw_accel: hw,
                    file_extension: "mp4".into(),
                    fallback_occurred: false,
                    fallback_reason: None,
                });
            }

            // AAC unavailable -> switch cleanly to WebM + Opus if available
            if support.has_h264 && !aac_ok && opus_ok {
                if let Some((w_enc, w_lbl)) = webm_vid() {
                    return Some(ResolvedNativeExportPlan {
                        requested_container: requested,
                        resolved_container: ExportContainer::Webm,
                        video_encoder: w_enc.into(),
                        video_codec_label: w_lbl.into(),
                        audio_encoder: Some("libopus".into()),
                        audio_codec_label: "Opus (libopus)".into(),
                        hw_accel: HardwareAccelBackend::Software,
                        file_extension: "webm".into(),
                        fallback_occurred: true,
                        fallback_reason: Some(format!(
                            "AAC audio encoder is unavailable; switched to WebM ({w_lbl} + Opus)."
                        )),
                    });
                }
            }

            if support.has_h264 {
                let (v_enc, v_lbl) = h264_enc(hw);
                return Some(ResolvedNativeExportPlan {
                    requested_container: requested,
                    resolved_container: ExportContainer::Mp4,
                    video_encoder: v_enc.into(),
                    video_codec_label: v_lbl.into(),
                    audio_encoder: None,
                    audio_codec_label: "Video-Only (audio encoder unavailable)".into(),
                    hw_accel: hw,
                    file_extension: "mp4".into(),
                    fallback_occurred: true,
                    fallback_reason: Some(
                        "AAC and Opus audio encoders are unavailable; exporting video-only MP4."
                            .into(),
                    ),
                });
            }

            if let Some((w_enc, w_lbl)) = webm_vid() {
                return Some(ResolvedNativeExportPlan {
                    requested_container: requested,
                    resolved_container: ExportContainer::Webm,
                    video_encoder: w_enc.into(),
                    video_codec_label: w_lbl.into(),
                    audio_encoder: if opus_ok { Some("libopus".into()) } else { None },
                    audio_codec_label: if opus_ok {
                        "Opus (libopus)".into()
                    } else {
                        "Video-Only".into()
                    },
                    hw_accel: HardwareAccelBackend::Software,
                    file_extension: "webm".into(),
                    fallback_occurred: true,
                    fallback_reason: Some(format!(
                        "H.264 video encoder is unavailable; switched to WebM ({w_lbl})."
                    )),
                });
            }
            None
        }
        ExportContainer::Webm => {
            if let Some((w_enc, w_lbl)) = webm_vid() {
                let missing_audio = include_audio && !opus_ok;
                return Some(ResolvedNativeExportPlan {
                    requested_container: requested,
                    resolved_container: ExportContainer::Webm,
                    video_encoder: w_enc.into(),
                    video_codec_label: w_lbl.into(),
                    audio_encoder: if opus_ok { Some("libopus".into()) } else { None },
                    audio_codec_label: if opus_ok {
                        "Opus (libopus)".into()
                    } else if include_audio {
                        "Video-Only (Opus unavailable)".into()
                    } else {
                        "Muted (Timeline)".into()
                    },
                    hw_accel: HardwareAccelBackend::Software,
                    file_extension: "webm".into(),
                    fallback_occurred: missing_audio,
                    fallback_reason: if missing_audio {
                        Some("Opus audio encoder is unavailable; exporting video-only WebM.".into())
                    } else {
                        None
                    },
                });
            }

            if support.has_h264 {
                let (v_enc, v_lbl) = h264_enc(hw);
                return Some(ResolvedNativeExportPlan {
                    requested_container: requested,
                    resolved_container: ExportContainer::Mp4,
                    video_encoder: v_enc.into(),
                    video_codec_label: v_lbl.into(),
                    audio_encoder: if aac_ok { Some("aac".into()) } else { None },
                    audio_codec_label: if aac_ok {
                        "AAC".into()
                    } else {
                        "Video-Only".into()
                    },
                    hw_accel: hw,
                    file_extension: "mp4".into(),
                    fallback_occurred: true,
                    fallback_reason: Some(format!(
                        "VP9/VP8 encoders are unavailable; switched to MP4 ({v_lbl})."
                    )),
                });
            }
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mp4_without_aac_falls_back_to_webm_vp9_opus() {
        let matrix = NativeCodecSupportMatrix {
            has_h264: true,
            has_vp9: true,
            has_vp8: true,
            has_aac: false,
            has_opus: true,
            hw_accel_candidates: vec![HardwareAccelBackend::Software],
        };
        let plan = resolve_native_export_plan(ExportContainer::Mp4, &matrix, true, false)
            .expect("plan resolved");
        assert_eq!(plan.resolved_container, ExportContainer::Webm);
        assert_eq!(plan.video_encoder, "libvpx-vp9");
        assert_eq!(plan.audio_encoder.as_deref(), Some("libopus"));
        assert!(plan.fallback_occurred);
    }

    #[test]
    fn mp4_with_nvenc_and_aac_selects_hardware_encoder() {
        let matrix = NativeCodecSupportMatrix {
            has_h264: true,
            has_vp9: true,
            has_vp8: true,
            has_aac: true,
            has_opus: true,
            hw_accel_candidates: vec![HardwareAccelBackend::Nvenc, HardwareAccelBackend::Software],
        };
        let plan = resolve_native_export_plan(ExportContainer::Mp4, &matrix, true, true)
            .expect("plan resolved");
        assert_eq!(plan.resolved_container, ExportContainer::Mp4);
        assert_eq!(plan.video_encoder, "h264_nvenc");
        assert_eq!(plan.hw_accel, HardwareAccelBackend::Nvenc);
        assert!(!plan.fallback_occurred);
    }
}
