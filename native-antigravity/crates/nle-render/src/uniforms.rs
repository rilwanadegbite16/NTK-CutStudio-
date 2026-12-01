//! GPU uniform buffer structs & 3D LUT texture packing with byte-exact parity to `src/core/wgslPipeline.ts`.

use bytemuck::{Pod, Zeroable};
use nle_core::{
    ClipMaskShape, CubeLutData, CubeLutDimension, EffectiveClipParams, PresetBlendMode,
    RichTransitionType, WatermarkRemovalRegion,
};

/// 128-byte uniform buffer (8 x `vec4<f32>`) matching `CompositorUniforms` in `compositor.wgsl`
/// and `src/core/wgslPipeline.ts` byte-for-byte.
#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable, PartialEq)]
pub struct CompositorUniforms {
    /// `[exposure, contrast, saturation, temperature]`
    pub grading0: [f32; 4],
    /// `[tint, glow, vignette, grain]`
    pub grading1: [f32; 4],
    /// `[sharpen, rgb_split, opacity, lut_intensity]`
    pub fx0: [f32; 4],
    /// `[lift_r, lift_g, lift_b, frame_index]`
    pub lift_frame: [f32; 4],
    /// `[gamma_r, gamma_g, gamma_b, transition_code]`
    pub gamma_tr: [f32; 4],
    /// `[gain_r, gain_g, gain_b, transition_progress]`
    pub gain_tr_prog: [f32; 4],
    /// `[mask_shape_code, center_x, center_y, width]`
    pub mask0: [f32; 4],
    /// `[height, rotation_rad, feather, invert_flag]`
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
            mask0: [0.0, 0.5, 0.5, 0.5],
            mask1: [0.5, 0.0, 0.2, 0.0],
        }
    }
}

impl CompositorUniforms {
    /// Map canonical `nle_core::EffectiveClipParams` directly to the 128-byte WGSL uniform block.
    pub fn from_effective_params(
        eff: &EffectiveClipParams,
        frame_index: i64,
        transition_type: Option<RichTransitionType>,
        transition_progress: f32,
        transition_alpha: f32,
    ) -> Self {
        let mask_shape = eff.mask.as_ref().map(|m| m.shape).unwrap_or(ClipMaskShape::None);
        let mask_code = match mask_shape {
            ClipMaskShape::None => 0.0,
            ClipMaskShape::Circle => 1.0,
            ClipMaskShape::Rectangle => 2.0,
            ClipMaskShape::Linear => 3.0,
        };
        let (cx, cy, mw, mh, mrot, mfeather, minv) = if let Some(m) = &eff.mask {
            (
                m.center_x as f32,
                m.center_y as f32,
                m.width as f32,
                m.height as f32,
                (m.rotation as f32).to_radians(),
                m.feather as f32,
                if m.invert { 1.0 } else { 0.0 },
            )
        } else {
            (0.5, 0.5, 0.5, 0.5, 0.0, 0.2, 0.0)
        };

        let lut_intensity = eff
            .preset_fx
            .active_lut
            .as_ref()
            .map(|l| l.intensity as f32)
            .unwrap_or(0.0);

        let opacity = (eff.transform.opacity as f32 * transition_alpha).clamp(0.0, 1.0);

        Self {
            grading0: [
                eff.color.exposure as f32,
                eff.color.contrast as f32,
                eff.color.saturation as f32,
                eff.color.temperature as f32,
            ],
            grading1: [
                eff.color.tint as f32,
                eff.color.glow as f32,
                eff.preset_fx.vignette as f32,
                eff.preset_fx.grain as f32,
            ],
            fx0: [
                eff.preset_fx.sharpen as f32,
                eff.preset_fx.rgb_split as f32,
                opacity,
                lut_intensity,
            ],
            lift_frame: [
                eff.color.lift[0] as f32,
                eff.color.lift[1] as f32,
                eff.color.lift[2] as f32,
                frame_index as f32,
            ],
            gamma_tr: [
                eff.color.gamma[0] as f32,
                eff.color.gamma[1] as f32,
                eff.color.gamma[2] as f32,
                transition_type.map(|t| t.wgsl_code()).unwrap_or(0.0),
            ],
            gain_tr_prog: [
                eff.color.gain[0] as f32,
                eff.color.gain[1] as f32,
                eff.color.gain[2] as f32,
                transition_progress.clamp(0.0, 1.0),
            ],
            mask0: [mask_code, cx, cy, mw],
            mask1: [mh, mrot, mfeather, minv],
        }
    }
}

/// 64-byte uniform buffer (4 x `vec4<f32>`) for `transition_composite.wgsl`.
#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable, PartialEq)]
pub struct TransitionCompositeUniforms {
    /// `[transition_code, progress, blend_mode_code, opacity]`
    pub params0: [f32; 4],
    /// `[scale_x, scale_y, pos_x, pos_y]`
    pub params1: [f32; 4],
    /// `[rotation_rad, watermark_x, watermark_y, watermark_w]`
    pub params2: [f32; 4],
    /// `[watermark_h, watermark_strength, watermark_mode, reserved]`
    pub params3: [f32; 4],
}

impl Default for TransitionCompositeUniforms {
    fn default() -> Self {
        Self {
            params0: [0.0, 0.0, 0.0, 1.0],
            params1: [1.0, 1.0, 0.0, 0.0],
            params2: [0.0, 0.0, 0.0, 0.0],
            params3: [0.0, 0.0, 0.0, 0.0],
        }
    }
}

impl TransitionCompositeUniforms {
    pub fn for_transition(
        transition: RichTransitionType,
        progress: f32,
        watermark: Option<&WatermarkRemovalRegion>,
    ) -> Self {
        let mut u = Self::default();
        u.params0 = [transition.wgsl_code(), progress.clamp(0.0, 1.0), 0.0, 1.0];
        if let Some(wm) = watermark {
            if wm.enabled {
                u.params2[1] = wm.x as f32;
                u.params2[2] = wm.y as f32;
                u.params2[3] = wm.width as f32;
                u.params3[0] = wm.height as f32;
                u.params3[1] = wm.strength as f32;
            }
        }
        u
    }

    pub fn for_layer_blend(
        blend_mode: PresetBlendMode,
        opacity: f32,
        scale: [f32; 2],
        position: [f32; 2],
        rotation_deg: f32,
    ) -> Self {
        let blend_code = match blend_mode {
            PresetBlendMode::Normal => 0.0,
            PresetBlendMode::Screen => 1.0,
            PresetBlendMode::Multiply => 2.0,
            PresetBlendMode::Overlay => 3.0,
            PresetBlendMode::SoftLight => 4.0,
        };
        Self {
            params0: [0.0, 0.0, blend_code, opacity.clamp(0.0, 1.0)],
            params1: [scale[0], scale[1], position[0], position[1]],
            params2: [rotation_deg.to_radians(), 0.0, 0.0, 0.0],
            params3: [0.0, 0.0, 0.0, 0.0],
        }
    }
}

/// Packed `Rgba8Unorm` 3D LUT texture data ready for `wgpu::Queue::write_texture`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Lut3dRgba8Upload {
    pub cache_key: String,
    pub size: u32,
    pub rgba: Vec<u8>,
}

impl Lut3dRgba8Upload {
    /// 2x2x2 neutral identity LUT fallback when no LUT is active.
    pub fn identity_2x2x2() -> Self {
        let mut rgba = Vec::with_capacity(8 * 4);
        for b in 0..2 {
            for g in 0..2 {
                for r in 0..2 {
                    rgba.push(if r == 1 { 255 } else { 0 });
                    rgba.push(if g == 1 { 255 } else { 0 });
                    rgba.push(if b == 1 { 255 } else { 0 });
                    rgba.push(255);
                }
            }
        }
        Self {
            cache_key: "__identity_2x2x2__".to_string(),
            size: 2,
            rgba,
        }
    }

    /// Pack a flat `[r, g, b, ...]` float table (`size^3 * 3`) into RGBA8 bytes.
    pub fn from_rgb_table(cache_key: impl Into<String>, size: u32, rgb_table: &[f32]) -> Self {
        let texels = (size as usize).pow(3);
        let mut rgba = vec![255u8; texels * 4];
        for i in 0..texels {
            let src = i * 3;
            let dst = i * 4;
            if src + 2 < rgb_table.len() {
                rgba[dst] = (rgb_table[src].clamp(0.0, 1.0) * 255.0).round() as u8;
                rgba[dst + 1] = (rgb_table[src + 1].clamp(0.0, 1.0) * 255.0).round() as u8;
                rgba[dst + 2] = (rgb_table[src + 2].clamp(0.0, 1.0) * 255.0).round() as u8;
                rgba[dst + 3] = 255;
            }
        }
        Self {
            cache_key: cache_key.into(),
            size,
            rgba,
        }
    }

    /// Convert a parsed `nle_core::CubeLutData` (1D or 3D) into a 3D GPU texture upload.
    pub fn from_cube_lut(lut: &CubeLutData) -> Self {
        match lut.dimension {
            CubeLutDimension::D3 => Self::from_rgb_table(
                format!("3d:{}:{}", lut.title, lut.size),
                lut.size as u32,
                &lut.table,
            ),
            CubeLutDimension::D1 => {
                // Promote 1D LUT to 17^3 3D texture so a single unified WGSL shader samples both.
                let size = 17usize;
                let mut table = Vec::with_capacity(size * size * size * 3);
                for bi in 0..size {
                    for gi in 0..size {
                        for ri in 0..size {
                            let r = ri as f32 / (size - 1) as f32;
                            let g = gi as f32 / (size - 1) as f32;
                            let b = bi as f32 / (size - 1) as f32;
                            let [or, og, ob] = nle_core::sample_cube_lut(lut, r, g, b);
                            table.push(or);
                            table.push(og);
                            table.push(ob);
                        }
                    }
                }
                Self::from_rgb_table(format!("1d:{}:{}", lut.title, lut.size), size as u32, &table)
            }
        }
    }
}
