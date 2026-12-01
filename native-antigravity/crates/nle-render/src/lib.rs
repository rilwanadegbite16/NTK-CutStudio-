//! `nle-render`: Native `wgpu` WGSL compositor, 3D LUT texture uploader, and dual-layer transition renderer.

pub mod pipeline;
pub mod uniforms;

pub use pipeline::{
    aligned_bytes_per_row, unpad_rgba_rows, validate_wgsl_source, RenderError, WgpuCompositor,
    COMPOSITOR_WGSL, TRANSITION_COMPOSITE_WGSL,
};
pub use uniforms::{CompositorUniforms, Lut3dRgba8Upload, TransitionCompositeUniforms};

#[cfg(test)]
mod tests {
    use super::*;
    use nle_core::{
        build_builtin_3d_lut, compute_effective_clip_params, create_empty_timeline,
        BuiltInLutStyle, ClipMetadata, MediaReference, OtioClip, RationalTime, RichTransitionType,
        TimeRange,
    };
    use std::collections::BTreeMap;

    #[test]
    fn compositor_uniforms_layout_is_exact_128_bytes() {
        assert_eq!(std::mem::size_of::<CompositorUniforms>(), 128);
        assert_eq!(std::mem::align_of::<CompositorUniforms>(), 4);
        assert_eq!(std::mem::size_of::<TransitionCompositeUniforms>(), 64);

        let u = CompositorUniforms::default();
        let bytes = bytemuck::bytes_of(&u);
        assert_eq!(bytes.len(), 128);
    }

    #[test]
    fn wgsl_shaders_parse_and_validate_cleanly_with_naga() {
        let grade_mod =
            validate_wgsl_source(COMPOSITOR_WGSL).expect("compositor.wgsl must validate cleanly");
        let entry_names: Vec<&str> = grade_mod
            .entry_points
            .iter()
            .map(|e| e.name.as_str())
            .collect();
        assert!(entry_names.contains(&"vs_main"));
        assert!(entry_names.contains(&"fs_main"));

        let tr_mod = validate_wgsl_source(TRANSITION_COMPOSITE_WGSL)
            .expect("transition_composite.wgsl must validate cleanly");
        let tr_entries: Vec<&str> = tr_mod
            .entry_points
            .iter()
            .map(|e| e.name.as_str())
            .collect();
        assert!(tr_entries.contains(&"vs_main"));
        assert!(tr_entries.contains(&"fs_main"));
    }

    #[test]
    fn lut_upload_packing_and_row_stride_unpadding() {
        let lut = build_builtin_3d_lut(BuiltInLutStyle::Kodak2383);
        let upload = Lut3dRgba8Upload::from_cube_lut(&lut);
        assert_eq!(upload.size, 9);
        assert_eq!(upload.rgba.len(), 9 * 9 * 9 * 4);
        // Every alpha byte must be opaque 255
        assert!(upload.rgba.chunks_exact(4).all(|px| px[3] == 255));

        // Test 256-byte row alignment & unpadding on a non-multiple-of-64 width (e.g. 10x2)
        assert_eq!(aligned_bytes_per_row(10), 256);
        let mut padded = vec![0u8; 256 * 2];
        padded[0..4].copy_from_slice(&[10, 20, 30, 255]);
        padded[256..260].copy_from_slice(&[40, 50, 60, 255]);
        let unpadded = unpad_rgba_rows(&padded, 10, 2);
        assert_eq!(unpadded.len(), 10 * 2 * 4);
        assert_eq!(&unpadded[0..4], &[10, 20, 30, 255]);
        assert_eq!(&unpadded[40..44], &[40, 50, 60, 255]);
    }

    #[test]
    fn uniforms_map_from_core_effective_params() {
        let _tl = create_empty_timeline("test", 30.0, 1920, 1080);
        let clip = OtioClip {
            schema: "Clip.2".into(),
            id: "c1".into(),
            name: "Shot".into(),
            source_range: TimeRange::new(RationalTime::zero(30.0), RationalTime::new(60, 30.0)),
            media_reference: MediaReference::Missing {
                name: "x".into(),
                available_range: None,
                metadata: BTreeMap::new(),
            },
            enabled: true,
            effects: Vec::new(),
            markers: Vec::new(),
            metadata: ClipMetadata::default(),
        };
        let eff = compute_effective_clip_params(&clip, 10, &[]);
        let u = CompositorUniforms::from_effective_params(
            &eff,
            10,
            Some(RichTransitionType::GlitchRgb),
            0.5,
            0.8,
        );
        assert_eq!(u.lift_frame[3], 10.0);
        assert_eq!(u.gamma_tr[3], 7.0);
        assert_eq!(u.gain_tr_prog[3], 0.5);
        assert!((u.fx0[2] - 0.8).abs() < 1e-6);
    }

    #[test]
    fn headless_wgpu_compositor_renders_or_reports_missing_adapter_cleanly() {
        match WgpuCompositor::new_headless(16, 16) {
            Ok(mut comp) => {
                let mut frame_a = vec![0u8; 16 * 16 * 4];
                let mut frame_b = vec![0u8; 16 * 16 * 4];
                for px in frame_a.chunks_exact_mut(4) {
                    px.copy_from_slice(&[200, 100, 50, 255]);
                }
                for px in frame_b.chunks_exact_mut(4) {
                    px.copy_from_slice(&[40, 180, 220, 255]);
                }
                let graded = comp
                    .render_grade_frame(&frame_a, &CompositorUniforms::default(), None)
                    .expect("render grade frame");
                assert_eq!(graded.len(), 16 * 16 * 4);

                let tr_u = TransitionCompositeUniforms::for_transition(
                    RichTransitionType::SmpteDissolve,
                    0.5,
                    None,
                );
                let blended = comp
                    .render_transition_composite(&frame_a, &frame_b, &tr_u)
                    .expect("render dissolve frame");
                assert_eq!(blended.len(), 16 * 16 * 4);
                // Midpoint dissolve of R=200 and R=40 should be ~120
                assert!((blended[0] as i32 - 120).abs() <= 4);
            }
            Err(RenderError::NoAdapter) => {
                // Expected on headless CI / gVisor Linux containers with no Vulkan/Metal/DX12 device.
            }
            Err(other) => panic!("unexpected wgpu init error: {other}"),
        }
    }
}
