//! `nle-core`: Pure, zero-DOM, zero-GPU canonical timeline kernel for NTK CutStudio / Antigravity.

pub mod audio_mix_plan;
pub mod beat_detect;
pub mod command_stack;
pub mod cube_lut;
pub mod otio_model;
pub mod preset_registry;
pub mod rational_time;
pub mod speed_ramp;
pub mod watermark_removal;

pub use audio_mix_plan::{
    build_clip_gain_envelope, build_speed_ramp_audio_automation, merge_overlapping_windows,
    sample_gain_envelope, GainAutomationPoint, GainEnvelopeOptions, PlaybackRatePoint, TimeWindow,
};
pub use beat_detect::{
    detect_beat_markers_from_pcm, detect_beat_markers_from_peaks, BeatDetectionResult,
};
pub use command_stack::{CommandStore, EditCommand, KeyframeChannel};
pub use cube_lut::{
    build_builtin_3d_lut, parse_cube_lut, sample_cube_lut, BuiltInLutStyle, CubeLutData,
    CubeLutDimension, LutError,
};
pub use otio_model::{
    compute_effective_clip_params, create_empty_timeline, create_gap, deserialize_otio,
    evaluate_easing, evaluate_frame_plan, evaluate_keyframed_value, get_timeline_duration,
    get_track_duration, get_track_layout, serialize_otio, ClipAudioSettings, ClipColorGrade,
    ClipMaskSettings, ClipMaskShape, ClipMetadata, ClipTransform, EasingMode, EffectiveClipParams,
    EvaluatedFrameLayer, Keyframe, KeyframeChannels, MediaReference, OtioClip, OtioEffect,
    OtioError, OtioGap, OtioMarker, OtioStack, OtioTimeline, OtioTrack, OtioTransition,
    PositionedTrackItem, ProClipMetadata, ProjectSettings, RoutingBus, SimpleClipModifiers,
    TextOverlayStyle, TimelineMetadata, TrackChild, TrackHeaderState, TrackKind, TrackMetadata,
    TranscriptSegment,
};
pub use preset_registry::{
    builtin_presets, builtin_transitions, create_preset_stack_item_from_def,
    evaluate_preset_keyframed_value, evaluate_preset_stack, parse_preset_bundle,
    serialize_preset_bundle, ActiveLutSpec, EvaluatedPresetStackOutput, MotionPattern,
    PresetBlendMode, PresetBundleError, PresetBundleManifest, PresetCategory, PresetDefinition,
    PresetEffectParams, PresetKeyframe, PresetKeyframeEasing, PresetStackItem, RichTransitionType,
    ShortcutProfileId, TextAnimation, TextOverrideSpec, TintOverlaySpec,
    TransitionPresetDefinition, PRESET_BUNDLE_SCHEMA,
};
pub use rational_time::{
    rate_to_fraction, RationalTime, TimeError, TimeRange, AUDIO_RATE_48K, NTSC_23_976, NTSC_29_97,
    NTSC_59_94,
};
pub use speed_ramp::{
    create_speed_ramp_from_preset, evaluate_speed_at_normalized_time,
    map_timeline_frame_to_source_frame, SpeedRampConfig, SpeedRampEasing, SpeedRampPoint,
    SpeedRampPresetId,
};
pub use watermark_removal::{
    clamp_watermark_region, create_watermark_region, WatermarkCornerPreset, WatermarkRemovalMode,
    WatermarkRemovalRegion,
};

#[cfg(test)]
mod integration_tests {
    use super::*;
    use std::collections::BTreeMap;

    fn make_clip(id: &str, dur_frames: i64, fps: f64) -> OtioClip {
        OtioClip {
            schema: "Clip.2".into(),
            id: id.into(),
            name: id.into(),
            source_range: TimeRange::new(
                RationalTime::zero(fps),
                RationalTime::new(dur_frames, fps),
            ),
            media_reference: MediaReference::External {
                target_url: format!("file:///media/{id}.mp4"),
                available_range: Some(TimeRange::new(
                    RationalTime::zero(fps),
                    RationalTime::new(dur_frames * 2, fps),
                )),
                metadata: BTreeMap::new(),
            },
            enabled: true,
            effects: Vec::new(),
            markers: Vec::new(),
            metadata: ClipMetadata::default(),
        }
    }

    #[test]
    fn web_exported_otio_json_roundtrips_without_data_loss() {
        let web_json = r#"{
          "OTIO_SCHEMA": "Timeline.1",
          "id": "tl-web-001",
          "name": "Web Exported Sequence",
          "global_start_time": { "OTIO_SCHEMA": "RationalTime.1", "value": 0, "rate": 30 },
          "tracks": {
            "OTIO_SCHEMA": "Stack.1",
            "id": "root-stack",
            "name": "tracks",
            "children": [
              {
                "OTIO_SCHEMA": "Track.1",
                "id": "track-v1",
                "name": "V1 Main",
                "kind": "Video",
                "enabled": true,
                "children": [
                  {
                    "OTIO_SCHEMA": "Clip.2",
                    "id": "clip-hero",
                    "name": "Hero Shot",
                    "enabled": true,
                    "source_range": {
                      "OTIO_SCHEMA": "TimeRange.1",
                      "start_time": { "OTIO_SCHEMA": "RationalTime.1", "value": 15, "rate": 30 },
                      "duration": { "OTIO_SCHEMA": "RationalTime.1", "value": 90, "rate": 30 }
                    },
                    "media_reference": {
                      "OTIO_SCHEMA": "ExternalReference.1",
                      "target_url": "file:///footage/hero.mov"
                    },
                    "metadata": {
                      "cutcraft.pro": {
                        "transform": { "scaleX": 1.25, "scaleY": 1.25, "opacity": 0.9 },
                        "color": { "exposure": 0.3, "lift": [0.02, 0.0, -0.02], "gamma": [1.0, 1.05, 1.0], "gain": [1.1, 1.0, 0.95] },
                        "audio": { "volume": 0.85, "eqHighDb": 2.5, "autoDuck": true, "bus": "Music" },
                        "speed": 1.5,
                        "hasProEdits": true
                      },
                      "cutcraft.simple": {
                        "volumeOffset": 0.15,
                        "glowOffset": 0.2,
                        "speedMultiplier": 1.0,
                        "stylePreset": "cinematic",
                        "autoDuckOverride": null
                      }
                    }
                  }
                ],
                "metadata": {
                  "cutcraft.track": { "code": "V1", "locked": false, "muted": false, "solo": false, "syncLocked": true, "targetPatched": true, "volume": 1, "pan": 0 }
                }
              }
            ]
          },
          "metadata": {
            "cutcraft.settings": { "fps": 30, "width": 1920, "height": 1080, "aspectRatio": "16:9", "previewResolution": "1/2", "useProxies": false, "snapEnabled": true, "linkSelection": true, "masterVolume": 1, "masterMuted": false },
            "ntkcutstudio.shortcutProfile": "davinci"
          }
        }"#;

        let parsed = deserialize_otio(web_json).expect("parse web OTIO JSON");
        assert_eq!(parsed.name, "Web Exported Sequence");
        assert_eq!(parsed.metadata.shortcut_profile, Some(ShortcutProfileId::Davinci));
        let TrackChild::Clip(clip) = &parsed.tracks.children[0].children[0] else {
            panic!("expected Clip.2");
        };
        assert_eq!(clip.metadata.pro.transform.scale_x, 1.25);
        assert_eq!(clip.metadata.pro.audio.bus, RoutingBus::Music);
        assert_eq!(clip.metadata.simple.style_preset.as_deref(), Some("cinematic"));

        let eff = compute_effective_clip_params(clip, 0, &[]);
        assert!((eff.volume - 1.0).abs() < 1e-6);
        assert!((eff.color.glow - 0.2).abs() < 1e-6);
        assert!(eff.auto_duck);

        let reserialized = serialize_otio(&parsed).expect("serialize OTIO");
        let reparsed = deserialize_otio(&reserialized).expect("re-parse OTIO");
        assert_eq!(parsed, reparsed);
    }

    #[test]
    fn dual_mode_commands_presets_adjustment_layers_transitions_and_undo_redo() {
        let mut tl = create_empty_timeline("Native Test", 30.0, 1920, 1080);
        // Add 2 clips on V1
        let v1 = tl.tracks.children.iter_mut().find(|t| t.id == "track-v1").unwrap();
        v1.children.push(TrackChild::Clip(make_clip("c1", 90, 30.0)));
        v1.children.push(TrackChild::Clip(make_clip("c2", 90, 30.0)));

        let initial_json = serialize_otio(&tl).unwrap();
        let mut store = CommandStore::new(tl);

        // 1. Apply Pro keyframe + Simple macro -> verify Pro edits survive Simple edit
        assert!(store.apply(EditCommand::SetKeyframe {
            clip_id: "c1".into(),
            channel: KeyframeChannel::Opacity,
            keyframe: Keyframe {
                id: "kf-op-1".into(),
                time: RationalTime::new(0, 30.0),
                value: 0.5,
                easing: EasingMode::Linear,
                handles: None,
            },
        }));
        assert!(store.apply(EditCommand::UpdateSimpleMacro {
            clip_id: "c1".into(),
            simple: SimpleClipModifiers {
                volume_offset: 0.2,
                glow_offset: 0.3,
                speed_multiplier: 1.0,
                style_preset: Some("vivid".into()),
                auto_duck_override: Some(true),
            },
        }));

        // 2. Stack preset + speed ramp + watermark removal
        let presets = builtin_presets();
        assert!(store.apply(EditCommand::AddPresetToStack {
            clip_id: "c1".into(),
            preset: presets[0].clone(),
        }));
        assert!(store.apply(EditCommand::SetSpeedRamp {
            clip_id: "c1".into(),
            speed_ramp: Some(create_speed_ramp_from_preset(SpeedRampPresetId::BulletTime)),
        }));
        assert!(store.apply(EditCommand::AddWatermarkRemoval {
            clip_id: "c1".into(),
            region: create_watermark_region(WatermarkCornerPreset::BottomRight, "wm-1"),
        }));

        // 3. Add V2 adjustment layer + transition between c1 and c2
        assert!(store.apply(EditCommand::AddAdjustmentLayer {
            name: "Master Grade".into(),
            start_frame: 0,
            duration_frames: 180,
            initial_preset: Some(presets[1].clone()),
        }));
        assert!(store.apply(EditCommand::ApplyTransitionPreset {
            track_id: "track-v1".into(),
            after_clip_id: "c1".into(),
            transition_type: RichTransitionType::LightLeak,
            duration_frames: 24,
        }));

        // Evaluate frame right inside the transition (frame 85 = 5 frames before cut at 90)
        let layers = evaluate_frame_plan(store.state(), 85);
        assert_eq!(layers.len(), 2, "transition should composite both outgoing and incoming clips");
        assert!(layers.iter().all(|l| l.transition_type == Some(RichTransitionType::LightLeak)));
        // V2 adjustment layer Kodak 2383 LUT should cascade onto underlying clips
        assert!(layers.iter().all(|l| l.effective.preset_fx.active_lut.is_some()));

        let final_json = serialize_otio(store.state()).unwrap();
        assert_ne!(initial_json, final_json);

        // Undo all 7 commands -> exact match to initial state
        for _ in 0..7 {
            assert!(store.undo());
        }
        assert!(!store.can_undo());
        assert_eq!(serialize_otio(store.state()).unwrap(), initial_json);

        // Redo all 7 commands -> exact match to final state
        for _ in 0..7 {
            assert!(store.redo());
        }
        assert!(!store.can_redo());
        assert_eq!(serialize_otio(store.state()).unwrap(), final_json);
    }
}
