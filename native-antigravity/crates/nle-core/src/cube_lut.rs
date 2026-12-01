//! Industry-standard `.cube` 1D/3D LUT parser, trilinear sampler, and built-in procedural 9^3 LUTs.
//! 1:1 Rust port of `src/core/cubeLut.ts`.

use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error, Clone, PartialEq)]
pub enum LutError {
    #[error("LUT file is empty")]
    EmptyFile,
    #[error("missing LUT_3D_SIZE or LUT_1D_SIZE header in .cube file")]
    MissingSizeHeader,
    #[error("unsupported LUT size {0} (must be between 2 and 65 for 3D or 2..=4096 for 1D)")]
    UnsupportedSize(usize),
    #[error("invalid LUT domain bounds: min must be strictly less than max")]
    InvalidDomain,
    #[error("malformed RGB triplet at line {line}: {detail}")]
    MalformedTriplet { line: usize, detail: String },
    #[error("incomplete LUT data: expected {expected} RGB triplets, found {actual}")]
    IncompleteData { expected: usize, actual: usize },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CubeLutDimension {
    #[serde(rename = "1D")]
    D1,
    #[serde(rename = "3D")]
    D3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum BuiltInLutStyle {
    #[serde(rename = "teal-orange")]
    TealOrange,
    #[serde(rename = "kodak-2383")]
    Kodak2383,
    #[serde(rename = "fuji-eterna")]
    FujiEterna,
    #[serde(rename = "bleach-bypass")]
    BleachBypass,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CubeLutData {
    pub title: String,
    pub dimension: CubeLutDimension,
    pub size: usize,
    pub domain_min: [f32; 3],
    pub domain_max: [f32; 3],
    /// Flat RGB floats [r0, g0, b0, r1, g1, b1, ...] in standard `.cube` order (R fastest, then G, then B).
    pub table: Vec<f32>,
}

/// Parse an Adobe/Resolve `.cube` 1D or 3D LUT string with strict validation.
pub fn parse_cube_lut(raw_text: &str, fallback_title: &str) -> Result<CubeLutData, LutError> {
    let trimmed_all = raw_text.trim();
    if trimmed_all.is_empty() {
        return Err(LutError::EmptyFile);
    }

    let mut title = if fallback_title.trim().is_empty() {
        "Imported 3D LUT".to_string()
    } else {
        fallback_title.to_string()
    };
    let mut dimension: Option<CubeLutDimension> = None;
    let mut size: usize = 0;
    let mut domain_min = [0.0f32, 0.0, 0.0];
    let mut domain_max = [1.0f32, 1.0, 1.0];
    let mut table: Vec<f32> = Vec::new();

    for (idx, raw_line) in raw_text.lines().enumerate() {
        let line_no = idx + 1;
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let upper = line.to_ascii_uppercase();
        if upper.starts_with("TITLE") {
            let rest = line[5..].trim().trim_matches('"').trim();
            if !rest.is_empty() {
                title = rest.to_string();
            }
            continue;
        }
        if upper.starts_with("LUT_3D_SIZE") {
            let parts: Vec<&str> = line.split_whitespace().collect();
            let parsed = parts
                .get(1)
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(0);
            if !(2..=65).contains(&parsed) {
                return Err(LutError::UnsupportedSize(parsed));
            }
            dimension = Some(CubeLutDimension::D3);
            size = parsed;
            table.reserve(parsed * parsed * parsed * 3);
            continue;
        }
        if upper.starts_with("LUT_1D_SIZE") {
            let parts: Vec<&str> = line.split_whitespace().collect();
            let parsed = parts
                .get(1)
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(0);
            if !(2..=4096).contains(&parsed) {
                return Err(LutError::UnsupportedSize(parsed));
            }
            dimension = Some(CubeLutDimension::D1);
            size = parsed;
            table.reserve(parsed * 3);
            continue;
        }
        if upper.starts_with("DOMAIN_MIN") {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 4 {
                if let (Ok(r), Ok(g), Ok(b)) = (
                    parts[1].parse::<f32>(),
                    parts[2].parse::<f32>(),
                    parts[3].parse::<f32>(),
                ) {
                    if r.is_finite() && g.is_finite() && b.is_finite() {
                        domain_min = [r, g, b];
                    }
                }
            }
            continue;
        }
        if upper.starts_with("DOMAIN_MAX") {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 4 {
                if let (Ok(r), Ok(g), Ok(b)) = (
                    parts[1].parse::<f32>(),
                    parts[2].parse::<f32>(),
                    parts[3].parse::<f32>(),
                ) {
                    if r.is_finite() && g.is_finite() && b.is_finite() {
                        domain_max = [r, g, b];
                    }
                }
            }
            continue;
        }
        if upper.starts_with("LUT_3D_INPUT_RANGE") || upper.starts_with("LUT_1D_INPUT_RANGE") {
            continue;
        }

        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 3 {
            return Err(LutError::MalformedTriplet {
                line: line_no,
                detail: format!("expected 3 floats, got '{}'", line),
            });
        }
        let r = parts[0].parse::<f32>().map_err(|_| LutError::MalformedTriplet {
            line: line_no,
            detail: format!("invalid R value '{}'", parts[0]),
        })?;
        let g = parts[1].parse::<f32>().map_err(|_| LutError::MalformedTriplet {
            line: line_no,
            detail: format!("invalid G value '{}'", parts[1]),
        })?;
        let b = parts[2].parse::<f32>().map_err(|_| LutError::MalformedTriplet {
            line: line_no,
            detail: format!("invalid B value '{}'", parts[2]),
        })?;
        if !r.is_finite() || !g.is_finite() || !b.is_finite() {
            return Err(LutError::MalformedTriplet {
                line: line_no,
                detail: "non-finite float in RGB triplet".to_string(),
            });
        }
        table.push(r.clamp(0.0, 1.0));
        table.push(g.clamp(0.0, 1.0));
        table.push(b.clamp(0.0, 1.0));
    }

    let dim = dimension.ok_or(LutError::MissingSizeHeader)?;
    for c in 0..3 {
        if domain_max[c] <= domain_min[c] {
            return Err(LutError::InvalidDomain);
        }
    }

    let expected_entries = match dim {
        CubeLutDimension::D3 => size * size * size,
        CubeLutDimension::D1 => size,
    };
    let actual_entries = table.len() / 3;
    if actual_entries < expected_entries {
        return Err(LutError::IncompleteData {
            expected: expected_entries,
            actual: actual_entries,
        });
    }
    table.truncate(expected_entries * 3);

    Ok(CubeLutData {
        title,
        dimension: dim,
        size,
        domain_min,
        domain_max,
        table,
    })
}

fn safe_unit(v: f32) -> f32 {
    if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else if v.is_sign_positive() && v.is_infinite() {
        1.0
    } else {
        0.0
    }
}

/// Sample a 1D or 3D `.cube` LUT using exact trilinear/linear interpolation.
/// Safely clamps NaN, Infinity, negative, and HDR inputs to [0, 1].
pub fn sample_cube_lut(lut: &CubeLutData, r: f32, g: f32, b: f32) -> [f32; 3] {
    let nr = safe_unit((safe_unit(r) - lut.domain_min[0]) / (lut.domain_max[0] - lut.domain_min[0]).max(1e-6));
    let ng = safe_unit((safe_unit(g) - lut.domain_min[1]) / (lut.domain_max[1] - lut.domain_min[1]).max(1e-6));
    let nb = safe_unit((safe_unit(b) - lut.domain_min[2]) / (lut.domain_max[2] - lut.domain_min[2]).max(1e-6));
    let n = lut.size;
    if n < 2 {
        return [nr, ng, nb];
    }

    match lut.dimension {
        CubeLutDimension::D1 => {
            if lut.table.len() < n * 3 {
                return [nr, ng, nb];
            }
            let sample_1d = |v: f32, ch: usize| -> f32 {
                let scaled = v * (n - 1) as f32;
                let i0 = (scaled.floor() as usize).min(n - 1);
                let i1 = (i0 + 1).min(n - 1);
                let t = scaled - i0 as f32;
                let v0 = lut.table[i0 * 3 + ch];
                let v1 = lut.table[i1 * 3 + ch];
                (v0 + (v1 - v0) * t).clamp(0.0, 1.0)
            };
            [sample_1d(nr, 0), sample_1d(ng, 1), sample_1d(nb, 2)]
        }
        CubeLutDimension::D3 => {
            if lut.table.len() < n * n * n * 3 {
                return [nr, ng, nb];
            }
            let max_i = (n - 1) as f32;
            let rf = nr * max_i;
            let gf = ng * max_i;
            let bf = nb * max_i;

            let r0 = (rf.floor() as usize).min(n - 1);
            let g0 = (gf.floor() as usize).min(n - 1);
            let b0 = (bf.floor() as usize).min(n - 1);
            let r1 = (r0 + 1).min(n - 1);
            let g1 = (g0 + 1).min(n - 1);
            let b1 = (b0 + 1).min(n - 1);

            let dr = rf - r0 as f32;
            let dg = gf - g0 as f32;
            let db = bf - b0 as f32;

            let idx = |ri: usize, gi: usize, bi: usize| -> usize {
                ((bi * n + gi) * n + ri) * 3
            };

            let c000 = idx(r0, g0, b0);
            let c100 = idx(r1, g0, b0);
            let c010 = idx(r0, g1, b0);
            let c110 = idx(r1, g1, b0);
            let c001 = idx(r0, g0, b1);
            let c101 = idx(r1, g0, b1);
            let c011 = idx(r0, g1, b1);
            let c111 = idx(r1, g1, b1);

            let mut out = [0.0f32; 3];
            for ch in 0..3 {
                let c00 = lut.table[c000 + ch] * (1.0 - dr) + lut.table[c100 + ch] * dr;
                let c10 = lut.table[c010 + ch] * (1.0 - dr) + lut.table[c110 + ch] * dr;
                let c01 = lut.table[c001 + ch] * (1.0 - dr) + lut.table[c101 + ch] * dr;
                let c11 = lut.table[c011 + ch] * (1.0 - dr) + lut.table[c111 + ch] * dr;
                let c0 = c00 * (1.0 - dg) + c10 * dg;
                let c1 = c01 * (1.0 - dg) + c11 * dg;
                out[ch] = (c0 * (1.0 - db) + c1 * db).clamp(0.0, 1.0);
            }
            out
        }
    }
}

/// Build an exact 9x9x9 built-in procedural 3D LUT matching `src/core/cubeLut.ts`.
pub fn build_builtin_3d_lut(style: BuiltInLutStyle) -> CubeLutData {
    let size = 9usize;
    let mut table = Vec::with_capacity(size * size * size * 3);

    for bi in 0..size {
        for gi in 0..size {
            for ri in 0..size {
                let r = ri as f32 / (size - 1) as f32;
                let g = gi as f32 / (size - 1) as f32;
                let b = bi as f32 / (size - 1) as f32;
                let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;

                let (or, og, ob) = match style {
                    BuiltInLutStyle::TealOrange => {
                        let shadow = (1.0 - luma).powf(1.5);
                        let high = luma.powf(1.3);
                        (
                            r * 1.05 + high * 0.14 - shadow * 0.08,
                            g * 1.01 + shadow * 0.04 + high * 0.03,
                            b * 0.96 + shadow * 0.16 - high * 0.09,
                        )
                    }
                    BuiltInLutStyle::Kodak2383 => {
                        let s_curve = |v: f32| -> f32 {
                            let c = v.clamp(0.0, 1.0);
                            c * c * (3.0 - 2.0 * c) * 0.35 + c * 0.65
                        };
                        (
                            s_curve(r) * 1.04 + 0.015,
                            s_curve(g) * 1.01 + 0.008,
                            s_curve(b) * 0.94 + (1.0 - luma) * 0.045,
                        )
                    }
                    BuiltInLutStyle::FujiEterna => {
                        let fr = luma + (r - luma) * 0.82 + 0.015;
                        let fg = luma + (g - luma) * 0.88 + 0.025;
                        let fb = luma + (b - luma) * 0.86 + 0.018;
                        (fr * 0.92 + 0.04, fg * 0.93 + 0.045, fb * 0.92 + 0.04)
                    }
                    BuiltInLutStyle::BleachBypass => {
                        let desat_r = luma * 0.55 + r * 0.45;
                        let desat_g = luma * 0.55 + g * 0.45;
                        let desat_b = luma * 0.55 + b * 0.45;
                        let contrast = |v: f32| -> f32 { ((v - 0.5) * 1.32 + 0.5).clamp(0.0, 1.0) };
                        (
                            contrast(desat_r),
                            contrast(desat_g) * 0.98,
                            contrast(desat_b) * 1.03,
                        )
                    }
                };

                table.push(or.clamp(0.0, 1.0));
                table.push(og.clamp(0.0, 1.0));
                table.push(ob.clamp(0.0, 1.0));
            }
        }
    }

    let title = match style {
        BuiltInLutStyle::TealOrange => "NTK Teal & Orange 3D",
        BuiltInLutStyle::Kodak2383 => "NTK Kodak 2383 Print",
        BuiltInLutStyle::FujiEterna => "NTK Fuji Eterna Soft",
        BuiltInLutStyle::BleachBypass => "NTK Bleach Bypass",
    };

    CubeLutData {
        title: title.to_string(),
        dimension: CubeLutDimension::D3,
        size,
        domain_min: [0.0, 0.0, 0.0],
        domain_max: [1.0, 1.0, 1.0],
        table,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_2x2x2_identity_cube_and_samples_trilinear() {
        let cube = r#"
# Identity 2x2x2 cube
TITLE "Identity Test"
LUT_3D_SIZE 2
DOMAIN_MIN 0.0 0.0 0.0
DOMAIN_MAX 1.0 1.0 1.0
0.0 0.0 0.0
1.0 0.0 0.0
0.0 1.0 0.0
1.0 1.0 0.0
0.0 0.0 1.0
1.0 0.0 1.0
0.0 1.0 1.0
1.0 1.0 1.0
"#;
        let lut = parse_cube_lut(cube, "Fallback").expect("parse valid .cube");
        assert_eq!(lut.title, "Identity Test");
        assert_eq!(lut.dimension, CubeLutDimension::D3);
        assert_eq!(lut.size, 2);
        let mid = sample_cube_lut(&lut, 0.25, 0.5, 0.75);
        assert!((mid[0] - 0.25).abs() < 1e-5);
        assert!((mid[1] - 0.5).abs() < 1e-5);
        assert!((mid[2] - 0.75).abs() < 1e-5);
    }

    #[test]
    fn rejects_malformed_and_incomplete_cube_files() {
        assert!(matches!(parse_cube_lut("", "x"), Err(LutError::EmptyFile)));
        assert!(matches!(
            parse_cube_lut("TITLE \"No Size\"\n0 0 0\n", "x"),
            Err(LutError::MissingSizeHeader)
        ));
        assert!(matches!(
            parse_cube_lut("LUT_3D_SIZE 99\n", "x"),
            Err(LutError::UnsupportedSize(99))
        ));
        assert!(matches!(
            parse_cube_lut("LUT_3D_SIZE 2\n0 0 0\n1 1 1\n", "x"),
            Err(LutError::IncompleteData { expected: 8, actual: 2 })
        ));
        assert!(matches!(
            parse_cube_lut("LUT_3D_SIZE 2\n0.0 bad 0.0\n", "x"),
            Err(LutError::MalformedTriplet { line: 2, .. })
        ));
    }

    #[test]
    fn bleach_bypass_is_monotonic_and_clamps_non_finite_inputs() {
        let lut = build_builtin_3d_lut(BuiltInLutStyle::BleachBypass);
        let nan_out = sample_cube_lut(&lut, f32::NAN, f32::INFINITY, -0.5);
        for ch in nan_out {
            assert!(ch.is_finite() && (0.0..=1.0).contains(&ch));
        }
        let mut prev = -1.0f32;
        for i in 0..=16 {
            let v = i as f32 / 16.0;
            let [r, _, _] = sample_cube_lut(&lut, v, v, v);
            assert!(r >= prev - 1e-4, "bleach bypass inverted at step {i}: {r} < {prev}");
            prev = r;
        }
    }
}
