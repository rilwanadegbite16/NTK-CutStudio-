# NTK CutStudio — Native Rust + `wgpu` Antigravity Backend Architecture

This directory houses the compiled Rust + `wgpu` native NLE workspace (`nle-core`, `nle-render`, `nle-media`) with **zero Electron, zero WebView, and zero Chromium wrappers**, maintaining 1:1 wire and mathematical parity with the web reference kernel in `src/core/` and `src/engine/`.

## 1. Shared Rust Core (`crates/nle-core`)

Pure Rust with zero GPU/DOM/FFmpeg dependencies (portable to desktop, mobile via UniFFI, and WASM):
- **`rational_time.rs`**: Exact `i64` tick/frame arithmetic (`RationalTime`, `TimeRange`) with `i128` cross-multiplication for NTSC fractional rates (`23.976`, `29.97`, `59.94`), `48000` Hz audio, and `OTIO_SCHEMA` JSON round-tripping.
- **`otio_model.rs`**: Serde-serializable `camelCase` OpenTimelineIO tree (`Timeline.1` -> `Stack.1` -> `Track.1` -> `Clip.2` | `Gap.1` | `Transition.1` | nested `Stack.1`), Dual-Mode namespaces (`cutcraft.pro` + `cutcraft.simple`), `ntkcutstudio.presetStack`, V2 Adjustment Layers, `compute_effective_clip_params`, and `evaluate_frame_plan`.
- **`command_stack.rs`**: Deterministic `CommandStore` (`apply` / `undo` / `redo`) covering trimming, splitting, razor-all, roll/slip/rate-stretch, sync-lock ripple, Dual-Mode preservation, keyframes, preset stacks, adjustment layers, 12 transitions with auto-fit clamping, speed ramps, masks, watermark removal, markers, captions, and shortcut profiles.
- **`cube_lut.rs`**: Strict 1D/3D `.cube` LUT parser (`LutError`), trilinear sampler (with NaN/Infinity/HDR clamping), and built-in procedural 9³ LUTs (`teal-orange`, `kodak-2383`, `fuji-eterna`, `bleach-bypass`).
- **`preset_registry.rs`**: Built-in 12 rich transitions, visual/motion/audio presets, keyframed `evaluate_preset_stack()`, and `ntkcutstudio.preset-bundle.v1` JSON serialization/validation.
- **`speed_ramp.rs` / `beat_detect.rs` / `audio_mix_plan.rs` / `watermark_removal.rs`**: Exact Rust ports of the web time-remapping integrator, spectral-flux beat detector, overlapping auto-ducking & anti-click envelope planner, and watermark region helpers.

## 2. Native GPU Compositor (`crates/nle-render`)

Built on `wgpu` 24 + `bytemuck` + `naga` + `pollster`:
- **`shaders/compositor.wgsl`**: 1:1 mirror of `src/core/wgslPipeline.ts` with exact 128-byte `#[repr(C)] CompositorUniforms`, half-texel 3D LUT trilinear sampling (`texture_3d<f32>`), sub-LSB triangular anti-banding dither, 3-way Lift/Gamma/Gain wheels, glow/sharpen, film grain, vignette, RGB split, feathered masks, and optical transitions.
- **`shaders/transition_composite.wgsl`**: Dual-layer transition & blend-mode shader implementing all 12 rich transitions (`SMPTE_Dissolve`, `Dip_To_Black`, `Dip_To_White`, `Wipe_Left`, `Slide_Push`, `Smooth_Zoom`, `Whip_Spin`, `Flip_3D`, `Light_Leak`, `Film_Burn`, `Glitch_RGB`, `Audio_Sweep`), layer blend modes (`normal`, `screen`, `multiply`, `overlay`, `soft-light`), and watermark border-inpaint.
- **`src/pipeline.rs`**: Real `WgpuCompositor` supporting both headless export/testing (`new_headless`) and native OS surfaces (`from_device`), cached 3D LUT texture uploads, 256-byte `COPY_BYTES_PER_ROW_ALIGNMENT` staging readback, and graceful `RenderError::NoAdapter` / `DeviceRequest` handling.

## 3. Native Media Decode, Offline Audio Mixdown & Export (`crates/nle-media`)

- **`codec.rs`**: Hardware acceleration probing (`VideoToolbox`, `NVENC`, `VAAPI`, `MediaCodec`, `Software`) and `resolve_native_export_plan()` mirroring `src/core/codecNegotiation.ts` (including transparent MP4/AAC -> WebM/Opus fallback).
- **`audio_mixdown.rs`**: Pure Rust 48kHz stereo `f32` PCM offline mixdown engine applying overlapping dialogue auto-ducking, 12ms anti-click micro-fades, speed-ramp resampling, 4-stage biquad HPF/3-band EQ, soft-knee compressor, master limiter, and 16-bit RIFF/WAV encoding.
- **`pipeline.rs`**: Clean `MediaDecoder` & `MediaEncoder` traits with a working `FfmpegCliBackend` (works out of the box with system `ffmpeg`/`ffprobe`) plus an optional `--features ffmpeg-native` gate for direct `libavformat`/`libavcodec` zero-copy C-API integration.

## 4. Verification Commands

```bash
cd native-antigravity
cargo check --workspace --all-targets
cargo test --workspace
cargo check --workspace --all-features
```
