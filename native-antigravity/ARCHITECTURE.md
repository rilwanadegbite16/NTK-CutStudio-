# CutCraft Studio — Native Rust + `wgpu` Antigravity Architecture Blueprint

This directory is the direct native-port handoff scaffold for building CutCraft Studio as a **100% true native desktop & mobile NLE** in Antigravity — with **zero Electron, zero WebView, and zero Chromium wrappers**.

## 1. Shared Rust Core (`crates/nle-core`)

Every timeline invariant in the web/PWA prototype maps 1:1 to `nle-core`:
- **`rational_time.rs`**: Exact `i64` tick/frame arithmetic (`RationalTime`, `TimeRange`) with `i128` cross-multiplication for NTSC fractional rates (`23.976`, `29.97`, `59.94`) and zero floating-point drift.
- **`otio_model.rs`**: Serde-serializable OpenTimelineIO JSON tree (`Timeline.1` -> `Stack.1` -> `Track.1` -> `Clip.2` | `Gap.1` | `Transition.1` | nested `Stack.1`). Files exported as `.otio` from the browser PWA open directly in the native app without migration.
- **`command_stack.rs`**: Deterministic `CommandStore` (`apply` / `undo` / `redo`) enforcing Dual-Mode zero-data-loss (`cutcraft.pro` vs `cutcraft.simple` namespaces) and implicit sync-lock across tracks on magnetic ripple edits.

## 2. Native GPU Compositor (`crates/nle-render` + Shared WGSL Shaders)

The production WGSL shader (`src/core/wgslPipeline.ts`) is mirrored 1:1 in **`crates/nle-render/shaders/compositor.wgsl`** with an identical 128-byte `#[repr(C)] CompositorUniforms` (`bytemuck::Pod`) buffer and 3D `Rgba8Unorm` LUT texture upload helper (`crates/nle-render/src/lib.rs`) using **`wgpu`**:
- **Shared GPU Passes**: True trilinear 3D `.cube` LUT sampling (`textureSampleLevel` on `texture_3d<f32>`), 3-way Lift / Gamma / Gain color wheels, separable blur/glow & sharpen, procedural film grain, radial vignette, chromatic RGB split, feathered Shape/Linear/Radial masks (`circle`, `rectangle`, `linear` with invert), and transitions.
- **Windows**: DirectX 12 / Vulkan backend (`wgpu::Backends::DX12 | VULKAN`)
- **Linux**: Vulkan backend (`wgpu::Backends::VULKAN`)
- **macOS / iOS**: Metal backend (`wgpu::Backends::METAL`)
- **Android**: Vulkan / GLES3 backend (`wgpu::Backends::VULKAN`)
- **Zero-Copy Frame Upload**: Hardware-decoded NV12 / P010 surfaces map directly to external `wgpu::Texture` planes (D3D11/DX12 shared handle on Windows, `IOSurface` / `CVPixelBuffer` on Apple, `AHardwareBuffer` on Android, DMA-BUF on Linux) with a single YUV-to-RGB + color-grade WGSL pass.

## 3. Native Media Decode, Audio Clock & Export Pipeline

Replace browser `WebCodecs` + `Web Audio API` adapters with hardware-accelerated native crates behind the exact same `MediaDecoder`, `AudioEngine`, and `MediaExporter` traits:
- **Decode / Mux / Export**: `ffmpeg-next` (libavformat/libavcodec) configured with hardware accel (`d3d11va` / `nvdec` on Windows, `vaapi` on Linux, `VideoToolbox` on macOS/iOS, `MediaCodec` on Android).
- **Audio Clock & Mixer**: `cpal` + lock-free `ringbuf` real-time audio callback thread acting as the master playback clock; video frames pace strictly against the sample-accurate audio presentation timestamp.
- **Background Proxy Generator**: Dedicated `rayon` / `tokio` worker pool transcoding 4K/8K camera originals to 720p intra-frame proxies in the OS cache directory while export always binds the full-resolution `target_url`.

## 4. True Native OS & Mobile UI Toolkits (No Browser Wrappers)

Expose `nle-core` + `nle-gpu` via **UniFFI** (Swift/Kotlin bindings) or direct Rust native UI crates, embedding a native `wgpu::Surface` viewport directly inside the platform window:
- **Windows**: WinUI 3 (`windows-rs`) or **Slint / GPUI / Iced** with native Win32 SwapChainPanel hosting `wgpu`.
- **Linux**: **GTK4 + libadwaita** (`gtk4-rs`) or **COSMIC / Iced** with Wayland subsurface hosting `wgpu`.
- **iOS / iPadOS / macOS**: **SwiftUI + AppKit/UIKit** calling `nle-core` over UniFFI and hosting `CAMetalLayer` bound directly to `wgpu`.
- **Android**: **Jetpack Compose** calling `nle-core` over UniFFI/JNI and hosting `SurfaceView` (`ANativeWindow`) bound directly to `wgpu`.
