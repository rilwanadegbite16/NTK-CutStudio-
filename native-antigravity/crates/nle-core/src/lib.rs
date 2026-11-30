//! CutCraft Studio Native Core (`nle-core`)
//! Shared Rust timeline kernel portable across Windows (WinUI/Slint/egui/wgpu),
//! Linux (GTK4/Cosmic/wgpu), macOS/iOS (SwiftUI + UniFFI + Metal/wgpu),
//! and Android (Jetpack Compose + UniFFI + Vulkan/wgpu).

pub mod rational_time;
pub mod otio_model;
pub mod command_stack;

pub use command_stack::{CommandError, CommandStore, EditCommand};
pub use otio_model::{
    MediaReference, OtioClip, OtioGap, OtioStack, OtioTimeline, OtioTrack, OtioTransition,
    ProClipMetadata, SimpleClipModifiers, TrackChild, TrackKind,
};
pub use rational_time::{RationalTime, TimeRange};
