//! `nle-media`: Native media decode, encode, muxing, codec negotiation, and offline stereo audio mixdown.

pub mod audio_mixdown;
pub mod codec;
pub mod pipeline;

pub use audio_mixdown::{
    encode_wav_pcm16, render_offline_audio_mixdown, AudioClipMixInput, StereoPcmBuffer,
};
pub use codec::{
    probe_ffmpeg_capabilities, resolve_native_export_plan, ExportContainer, HardwareAccelBackend,
    NativeCodecSupportMatrix, ResolvedNativeExportPlan,
};
pub use pipeline::{
    EncodeJobConfig, ExportOutputSummary, FfmpegCliBackend, MediaDecoder, MediaEncoder, MediaError,
    MediaProbeInfo,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_ffmpeg_binary_returns_structured_tool_not_found_error() {
        let backend = FfmpegCliBackend {
            ffmpeg_bin: "ntk_nonexistent_ffmpeg_bin_12345".into(),
            ffprobe_bin: "ntk_nonexistent_ffprobe_bin_12345".into(),
        };
        assert!(!backend.is_available());
        let err = backend
            .probe(std::path::Path::new("/tmp/does_not_exist.mp4"))
            .unwrap_err();
        assert!(matches!(err, MediaError::ToolNotFound(_)));
    }

    #[test]
    fn ffmpeg_cli_end_to_end_encode_probe_and_decode_rgba() {
        let backend = FfmpegCliBackend::default();
        if !backend.is_available() {
            // Gracefully pass when ffmpeg is not installed on the test runner
            return;
        }

        let width = 64u32;
        let height = 64u32;
        let mut frames = Vec::new();
        for i in 0..6u8 {
            let mut rgba = vec![0u8; (width * height * 4) as usize];
            for px in rgba.chunks_exact_mut(4) {
                px[0] = 40 + i * 30;
                px[1] = 120;
                px[2] = 200u8.saturating_sub(i * 25);
                px[3] = 255;
            }
            frames.push(rgba);
        }

        // Generate 0.2s stereo sine PCM audio mix
        let pcm = StereoPcmBuffer::silence(48_000, 0.25);
        let out_path = std::env::temp_dir().join(format!(
            "ntk-antigravity-test-{}.mp4",
            std::process::id()
        ));

        let summary = backend
            .encode_rgba_sequence(
                &EncodeJobConfig {
                    output_path: out_path.clone(),
                    width,
                    height,
                    fps: 30.0,
                    requested_container: ExportContainer::Mp4,
                    video_bitrate_kbps: 600,
                    prefer_hardware: false,
                },
                &frames,
                Some(&pcm),
            )
            .expect("encode synthetic frames via ffmpeg");

        assert_eq!(summary.frame_count, 6);
        assert!(summary.byte_size > 200);
        assert!(summary.output_path.exists());

        let probe = backend
            .probe(&summary.output_path)
            .expect("probe encoded media");
        assert_eq!(probe.width, width);
        assert_eq!(probe.height, height);

        let decoded = backend
            .decode_frame_rgba(&summary.output_path, 0.0, width, height)
            .expect("decode first frame back to RGBA");
        assert_eq!(decoded.len(), (width * height * 4) as usize);

        let _ = std::fs::remove_file(&summary.output_path);
    }
}
