//! Watermark / Logo Removal region definitions & clamping helpers.
//! 1:1 Rust port of `src/core/watermarkRemoval.ts`.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum WatermarkRemovalMode {
    #[serde(rename = "inpaint")]
    Inpaint,
    #[serde(rename = "blur")]
    Blur,
    #[serde(rename = "clone")]
    Clone,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum WatermarkCornerPreset {
    #[serde(rename = "top-left")]
    TopLeft,
    #[serde(rename = "top-right")]
    TopRight,
    #[serde(rename = "bottom-left")]
    BottomLeft,
    #[serde(rename = "bottom-right")]
    BottomRight,
    #[serde(rename = "center")]
    Center,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatermarkRemovalRegion {
    pub id: String,
    pub enabled: bool,
    pub label: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub mode: WatermarkRemovalMode,
    pub feather: f64,
    pub strength: f64,
}

fn round_decimals(val: f64, decimals: i32) -> f64 {
    let factor = 10f64.powi(decimals);
    (val * factor).round() / factor
}

pub fn clamp_watermark_region(mut region: WatermarkRemovalRegion) -> WatermarkRemovalRegion {
    let width = round_decimals(
        if region.width.is_finite() { region.width } else { 0.22 }.clamp(0.03, 0.85),
        4,
    );
    let height = round_decimals(
        if region.height.is_finite() { region.height } else { 0.12 }.clamp(0.03, 0.85),
        4,
    );
    let x = round_decimals(
        if region.x.is_finite() { region.x } else { 0.74 }.clamp(0.0, 1.0 - width),
        4,
    );
    let y = round_decimals(
        if region.y.is_finite() { region.y } else { 0.84 }.clamp(0.0, 1.0 - height),
        4,
    );
    let feather = round_decimals(
        if region.feather.is_finite() { region.feather } else { 0.35 }.clamp(0.0, 1.0),
        3,
    );
    let strength = round_decimals(
        if region.strength.is_finite() { region.strength } else { 1.0 }.clamp(0.1, 1.0),
        3,
    );
    region.x = x;
    region.y = y;
    region.width = width;
    region.height = height;
    region.feather = feather;
    region.strength = strength;
    region
}

pub fn create_watermark_region(preset: WatermarkCornerPreset, id: impl Into<String>) -> WatermarkRemovalRegion {
    let (label, x, y, width, height) = match preset {
        WatermarkCornerPreset::TopLeft => ("Top-Left", 0.03, 0.04, 0.22, 0.11),
        WatermarkCornerPreset::TopRight => ("Top-Right", 0.75, 0.04, 0.22, 0.11),
        WatermarkCornerPreset::BottomLeft => ("Bottom-Left", 0.03, 0.84, 0.24, 0.12),
        WatermarkCornerPreset::BottomRight => ("Bottom-Right", 0.73, 0.84, 0.24, 0.12),
        WatermarkCornerPreset::Center => ("Center Logo", 0.36, 0.42, 0.28, 0.16),
    };
    clamp_watermark_region(WatermarkRemovalRegion {
        id: id.into(),
        enabled: true,
        label: format!("Watermark ({label})"),
        x,
        y,
        width,
        height,
        mode: WatermarkRemovalMode::Inpaint,
        feather: 0.35,
        strength: 1.0,
    })
}
