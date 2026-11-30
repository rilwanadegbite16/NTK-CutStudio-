// Shared WGSL Compositor Shader — 1:1 parity with `src/core/wgslPipeline.ts`
// Runs natively in Rust via `wgpu` (DirectX 12 / Vulkan / Metal) and in Browser via WebGPU.

struct CompositorUniforms {
  grading0: vec4<f32>,    // exposure, contrast, saturation, temperature
  grading1: vec4<f32>,    // tint, glow, vignette, grain
  fx0: vec4<f32>,         // sharpen, rgbSplit, opacity, lutIntensity
  lift_frame: vec4<f32>,  // lift.r, lift.g, lift.b, frameIndex
  gamma_tr: vec4<f32>,    // gamma.r, gamma.g, gamma.b, transitionCode
  gain_trProg: vec4<f32>, // gain.r, gain.g, gain.b, transitionProgress
  mask0: vec4<f32>,       // shapeCode, centerX, centerY, width
  mask1: vec4<f32>,       // height, rotationRad, feather, invertFlag
};

@group(0) @binding(0) var linearSampler: sampler;
@group(0) @binding(1) var frameTex: texture_2d<f32>;
@group(0) @binding(2) var lut3dTex: texture_3d<f32>;
@group(0) @binding(3) var<uniform> u: CompositorUniforms;

struct VertexOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) idx: u32) -> VertexOut {
  var positions = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>( 1.0, -1.0), vec2<f32>(-1.0,  1.0),
    vec2<f32>(-1.0,  1.0), vec2<f32>( 1.0, -1.0), vec2<f32>( 1.0,  1.0),
  );
  var uvs = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 0.0),
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(1.0, 0.0),
  );
  var out: VertexOut;
  out.pos = vec4<f32>(positions[idx], 0.0, 1.0);
  out.uv = uvs[idx];
  return out;
}

fn hash12(p: vec2<f32>, seed: f32) -> f32 {
  let q = fract(p * vec2<f32>(123.34, 456.21) + seed * 0.137);
  let d = dot(q, q + 45.32);
  return fract(d * (q.x + q.y));
}

fn compute_mask_alpha(uv: vec2<f32>) -> f32 {
  let shape = u.mask0.x;
  if (shape < 0.5) {
    return 1.0;
  }
  let center = u.mask0.yz;
  let halfW = max(0.01, u.mask0.w * 0.5);
  let halfH = max(0.01, u.mask1.x * 0.5);
  let rot = u.mask1.y;
  let feather = max(0.002, u.mask1.z * 0.35);
  let invertFlag = u.mask1.w;

  let d = uv - center;
  let c = cos(-rot);
  let s = sin(-rot);
  let p = vec2<f32>(d.x * c - d.y * s, d.x * s + d.y * c);

  var m: f32 = 1.0;
  if (shape < 1.5) {
    let ell = length(vec2<f32>(p.x / halfW, p.y / halfH));
    m = 1.0 - smoothstep(1.0 - feather, 1.0 + feather, ell);
  } else if (shape < 2.5) {
    let q = abs(p) - vec2<f32>(halfW, halfH);
    let dist = max(q.x, q.y);
    m = 1.0 - smoothstep(-feather, feather, dist);
  } else {
    m = smoothstep(-feather, feather, p.y);
  }

  if (invertFlag > 0.5) {
    m = 1.0 - m;
  }
  return clamp(m, 0.0, 1.0);
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4<f32> {
  let dims = vec2<f32>(textureDimensions(frameTex, 0));
  let texel = 1.0 / max(dims, vec2<f32>(1.0, 1.0));
  let uv = in.uv;

  let trCode = u.gamma_tr.w;
  let trProg = u.gain_trProg.w;
  var splitAmt = u.fx0.y * 0.012;
  if (abs(trCode - 7.0) < 0.5) {
    let bell = sin(trProg * 3.14159265);
    splitAmt = splitAmt + bell * 0.025;
  }

  let baseSample = textureSampleLevel(frameTex, linearSampler, uv, 0.0);
  var rgb = baseSample.rgb;
  if (splitAmt > 0.0002) {
    let rS = textureSampleLevel(frameTex, linearSampler, clamp(uv + vec2<f32>(splitAmt, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).r;
    let bS = textureSampleLevel(frameTex, linearSampler, clamp(uv - vec2<f32>(splitAmt, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).b;
    rgb = vec3<f32>(rS, rgb.g, bS);
  }

  let glowAmt = u.grading1.y;
  let sharpenAmt = u.fx0.x;
  if (glowAmt > 0.01 || sharpenAmt > 0.01) {
    let rStep = texel * (1.5 + glowAmt * 4.5);
    let blurSum = (
      textureSampleLevel(frameTex, linearSampler, clamp(uv + vec2<f32>(rStep.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb +
      textureSampleLevel(frameTex, linearSampler, clamp(uv - vec2<f32>(rStep.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb +
      textureSampleLevel(frameTex, linearSampler, clamp(uv + vec2<f32>(0.0, rStep.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb +
      textureSampleLevel(frameTex, linearSampler, clamp(uv - vec2<f32>(0.0, rStep.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb
    ) * 0.25;
    if (sharpenAmt > 0.01) {
      rgb = rgb + (rgb - blurSum) * (sharpenAmt * 0.85);
    }
    if (glowAmt > 0.01) {
      let bright = max(blurSum - vec3<f32>(0.45), vec3<f32>(0.0));
      rgb = rgb + bright * (glowAmt * 0.72);
    }
  }

  let exposure = u.grading0.x;
  let contrast = u.grading0.y;
  let saturation = u.grading0.z;
  let temp = u.grading0.w;
  let tint = u.grading1.x;

  rgb = rgb * pow(2.0, exposure);
  rgb.r = rgb.r + temp * 0.14;
  rgb.b = rgb.b - temp * 0.14;
  rgb.g = rgb.g + tint * 0.10;
  rgb = (rgb - vec3<f32>(0.5)) * contrast + vec3<f32>(0.5);
  let luma = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3<f32>(luma), rgb, saturation);

  let lift = u.lift_frame.xyz;
  let gamma = max(u.gamma_tr.xyz, vec3<f32>(0.15));
  let gain = max(u.gain_trProg.xyz, vec3<f32>(0.05));
  rgb = clamp(rgb * gain + lift * (vec3<f32>(1.0) - rgb), vec3<f32>(0.0), vec3<f32>(1.0));
  rgb = pow(max(rgb, vec3<f32>(0.0001)), vec3<f32>(1.0) / gamma);

  let lutIntensity = u.fx0.w;
  if (lutIntensity > 0.001) {
    let lutDims = max(vec3<f32>(textureDimensions(lut3dTex, 0)), vec3<f32>(2.0));
    let lutScale = (lutDims - vec3<f32>(1.0)) / lutDims;
    let lutOffset = vec3<f32>(0.5) / lutDims;
    let lutCoord = clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)) * lutScale + lutOffset;
    let lutColor = textureSampleLevel(lut3dTex, linearSampler, lutCoord, 0.0).rgb;
    rgb = mix(rgb, lutColor, lutIntensity);
  }

  if (abs(trCode - 2.0) < 0.5) {
    let dip = abs(trProg * 2.0 - 1.0);
    rgb = rgb * dip;
  } else if (abs(trCode - 3.0) < 0.5) {
    let flash = 1.0 - abs(trProg * 2.0 - 1.0);
    rgb = mix(rgb, vec3<f32>(1.0), flash);
  } else if (abs(trCode - 5.0) < 0.5) {
    let bell = sin(trProg * 3.14159265);
    let leak = max(0.0, 1.0 - length(uv - vec2<f32>(0.3 + trProg * 0.4, 0.35)) * 1.35);
    rgb = rgb + vec3<f32>(1.0, 0.62, 0.22) * leak * bell * 0.85;
  } else if (abs(trCode - 6.0) < 0.5) {
    let bell = sin(trProg * 3.14159265);
    let burn = max(0.0, 1.0 - length(uv - vec2<f32>(0.7 - trProg * 0.4, 0.5)) * 1.25);
    rgb = rgb + vec3<f32>(1.0, 0.25, 0.08) * burn * bell * 0.95;
  }

  let vig = u.grading1.z;
  if (vig > 0.005) {
    let dist = length((uv - vec2<f32>(0.5)) * vec2<f32>(1.35, 1.0));
    let vigFactor = 1.0 - smoothstep(0.32, 0.95, dist) * vig * 0.85;
    rgb = rgb * vigFactor;
  }

  let grainAmt = u.grading1.w;
  if (grainAmt > 0.005) {
    let n = (hash12(uv * dims, u.lift_frame.w) - 0.5) * grainAmt * 0.22;
    rgb = rgb + vec3<f32>(n);
  } else {
    let d1 = hash12(uv * dims, u.lift_frame.w);
    let d2 = hash12(uv * dims + vec2<f32>(13.37, 7.11), u.lift_frame.w);
    let triDither = (d1 + d2 - 1.0) * (0.5 / 255.0);
    rgb = rgb + vec3<f32>(triDither);
  }

  let maskAlpha = compute_mask_alpha(uv);
  let outAlpha = clamp(baseSample.a * u.fx0.z * maskAlpha, 0.0, 1.0);

  return vec4<f32>(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)), outAlpha);
}
