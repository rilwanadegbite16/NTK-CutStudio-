//! NTK CutStudio Native `wgpu` Render Contract (`nle-render`).
//!
//! Mirrors `src/core/wgslPipeline.ts` byte-for-byte so `.otio` projects, `.cube` 3D LUTs,
//! 3-way Lift/Gamma/Gain wheels, Masks, Film Grain, Vignette, RGB Split, and GPU transitions
//! render identically on WebGPU (browser) and native `wgpu` (DX12 / Vulkan / Metal).

use bytemuck::{Pod, Zeroable};

/// Canonical WGSL shader source shared 1:1 with the web WebGPU compositor.
pub const COMPOSITOR_WGSL: &str = include_str!("../shaders/compositor.wgsl");

/// Exact 128-byte (8 x vec4<f32>) uniform buffer layout matching `packFullWgslUniforms`.
#[repr(C)]
#[derive(Copy, Clone, Debug, Pod, Zeroable)]
pub struct CompositorUniforms {
    /// [exposure, contrast, saturation, temperature]
    pub grading0: [f32; 4],
    /// [tint, glow, vignette, grain]
    pub grading1: [f32; 4],
    /// [sharpen, rgb_split, opacity, lut_intensity]
    pub fx0: [f32; 4],
    /// [lift_r, lift_g, lift_b, frame_index]
    pub lift_frame: [f32; 4],
    /// [gamma_r, gamma_g, gamma_b, transition_code]
    pub gamma_tr: [f32; 4],
    /// [gain_r, gain_g, gain_b, transition_progress]
    pub gain_tr_prog: [f32; 4],
    /// [mask_shape_code, center_x, center_y, width]
    pub mask0: [f32; 4],
    /// [height, rotation_rad, feather, invert_flag]
    pub mask1: [f32; 4],
}

impl Default for CompositorUniforms {
    fn default() -> Self {
        Self {
            grading0: [0.0, 1.0, 1.0, 0.0],
            grading1: [0.0, 0.0, 0.0, 0.0],
            fx0: [0.0, 0.0, 1.0, 0.0],
            lift_frame: [0.0, 0.0, 0.0, 0.0],
            gamma_tr: [1.0, 1.0, 1.0, 0.0],
            gain_tr_prog: [1.0, 1.0, 1.0, 0.0],
            mask0: [0.0, 0.5, 0.5, 0.6],
            mask1: [0.6, 0.0, 0.1, 0.0],
        }
    }
}

/// Tightly packed RGBA8 3D LUT texture upload ready for `wgpu::TextureFormat::Rgba8Unorm`
/// (`TextureDimension::D3`, extent `[size, size, size]`).
pub struct Lut3dRgba8Upload {
    pub size: u32,
    pub rgba_bytes: Vec<u8>,
}

impl Lut3dRgba8Upload {
    pub fn from_rgb_floats(size: u32, rgb_floats: &[f32]) -> Self {
        let total = (size as usize) * (size as usize) * (size as usize);
        let mut rgba_bytes = Vec::with_capacity(total * 4);
        for i in 0..total {
            let base = i * 3;
            let r = rgb_floats.get(base).copied().unwrap_or(0.0).clamp(0.0, 1.0);
            let g = rgb_floats.get(base + 1).copied().unwrap_or(0.0).clamp(0.0, 1.0);
            let b = rgb_floats.get(base + 2).copied().unwrap_or(0.0).clamp(0.0, 1.0);
            rgba_bytes.push((r * 255.0).round() as u8);
            rgba_bytes.push((g * 255.0).round() as u8);
            rgba_bytes.push((b * 255.0).round() as u8);
            rgba_bytes.push(255);
        }
        Self { size, rgba_bytes }
    }
}
