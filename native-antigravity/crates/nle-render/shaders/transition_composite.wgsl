// Dual-Layer Transition & Blend-Mode Compositor Shader for NTK CutStudio Native (`wgpu`)
// Supports all 12 rich transitions (Dissolve, Dip Black/White, Wipe, Slide Push, Smooth Zoom,
// Whip Spin, 3D Perspective Flip, Light Leak, Film Burn, Glitch RGB, Audio Sweep) and blend modes.

struct TransitionCompositeUniforms {
  params0: vec4<f32>, // transitionCode, progress (0..1), blendModeCode, opacity
  params1: vec4<f32>, // scaleX, scaleY, posX, posY
  params2: vec4<f32>, // rotationRad, watermarkX, watermarkY, watermarkW
  params3: vec4<f32>, // watermarkH, watermarkStrength, watermarkMode, reserved
};

@group(0) @binding(0) var linearSampler: sampler;
@group(0) @binding(1) var outgoingTex: texture_2d<f32>;
@group(0) @binding(2) var incomingTex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> u: TransitionCompositeUniforms;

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

fn sample_clamped(tex: texture_2d<f32>, uv: vec2<f32>) -> vec4<f32> {
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }
  return textureSampleLevel(tex, linearSampler, uv, 0.0);
}

fn rotate_uv(uv: vec2<f32>, angle: f32) -> vec2<f32> {
  let d = uv - vec2<f32>(0.5, 0.5);
  let c = cos(angle);
  let s = sin(angle);
  return vec2<f32>(d.x * c - d.y * s, d.x * s + d.y * c) + vec2<f32>(0.5, 0.5);
}

fn apply_blend_mode(base: vec3<f32>, top: vec3<f32>, mode: f32) -> vec3<f32> {
  if (abs(mode - 1.0) < 0.5) {
    // Screen
    return vec3<f32>(1.0) - (vec3<f32>(1.0) - base) * (vec3<f32>(1.0) - top);
  } else if (abs(mode - 2.0) < 0.5) {
    // Multiply
    return base * top;
  } else if (abs(mode - 3.0) < 0.5) {
    // Overlay
    let lo = 2.0 * base * top;
    let hi = vec3<f32>(1.0) - 2.0 * (vec3<f32>(1.0) - base) * (vec3<f32>(1.0) - top);
    return select(hi, lo, base < vec3<f32>(0.5));
  } else if (abs(mode - 4.0) < 0.5) {
    // Soft-light
    return (vec3<f32>(1.0) - 2.0 * top) * base * base + 2.0 * top * base;
  }
  return top;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4<f32> {
  let trCode = u.params0.x;
  let prog = clamp(u.params0.y, 0.0, 1.0);
  let blendCode = u.params0.z;
  let opacity = clamp(u.params0.w, 0.0, 1.0);

  let uv = in.uv;
  var outCol: vec4<f32>;

  if (trCode < 0.5) {
    // Standard layer composite (with optional transform & blend mode)
    let base = textureSampleLevel(outgoingTex, linearSampler, uv, 0.0);
    let centered = (uv - vec2<f32>(0.5, 0.5)) - u.params1.zw;
    let c = cos(-u.params2.x);
    let s = sin(-u.params2.x);
    let rot = vec2<f32>(centered.x * c - centered.y * s, centered.x * s + centered.y * c);
    let scale = max(abs(u.params1.xy), vec2<f32>(0.01, 0.01));
    let topUv = rot / scale + vec2<f32>(0.5, 0.5);
    let top = sample_clamped(incomingTex, topUv);
    let blended = apply_blend_mode(base.rgb, top.rgb, blendCode);
    let alpha = clamp(top.a * opacity, 0.0, 1.0);
    outCol = vec4<f32>(mix(base.rgb, blended, alpha), max(base.a, alpha));
  } else if (abs(trCode - 1.0) < 0.5 || abs(trCode - 12.0) < 0.5) {
    // 1: SMPTE_Dissolve, 12: Audio_Sweep
    let a = textureSampleLevel(outgoingTex, linearSampler, uv, 0.0);
    let b = textureSampleLevel(incomingTex, linearSampler, uv, 0.0);
    outCol = mix(a, b, prog);
  } else if (abs(trCode - 2.0) < 0.5) {
    // 2: Dip_To_Black
    let a = textureSampleLevel(outgoingTex, linearSampler, uv, 0.0);
    let b = textureSampleLevel(incomingTex, linearSampler, uv, 0.0);
    let k = abs(prog * 2.0 - 1.0);
    let chosen = select(b, a, prog < 0.5);
    outCol = vec4<f32>(chosen.rgb * k, chosen.a);
  } else if (abs(trCode - 3.0) < 0.5) {
    // 3: Dip_To_White
    let a = textureSampleLevel(outgoingTex, linearSampler, uv, 0.0);
    let b = textureSampleLevel(incomingTex, linearSampler, uv, 0.0);
    let flash = 1.0 - abs(prog * 2.0 - 1.0);
    let chosen = select(b, a, prog < 0.5);
    outCol = vec4<f32>(mix(chosen.rgb, vec3<f32>(1.0), flash), chosen.a);
  } else if (abs(trCode - 4.0) < 0.5) {
    // 4: Wipe_Left (soft edge)
    let a = textureSampleLevel(outgoingTex, linearSampler, uv, 0.0);
    let b = textureSampleLevel(incomingTex, linearSampler, uv, 0.0);
    let edge = smoothstep(prog - 0.02, prog + 0.02, 1.0 - uv.x);
    outCol = mix(b, a, edge);
  } else if (abs(trCode - 5.0) < 0.5) {
    // 5: Light_Leak
    let a = textureSampleLevel(outgoingTex, linearSampler, uv, 0.0);
    let b = textureSampleLevel(incomingTex, linearSampler, uv, 0.0);
    let base = mix(a, b, prog);
    let bell = sin(prog * 3.14159265);
    let leak = max(0.0, 1.0 - length(uv - vec2<f32>(0.3 + prog * 0.4, 0.35)) * 1.35);
    outCol = vec4<f32>(base.rgb + vec3<f32>(1.0, 0.62, 0.22) * leak * bell * 0.85, base.a);
  } else if (abs(trCode - 6.0) < 0.5) {
    // 6: Film_Burn
    let a = textureSampleLevel(outgoingTex, linearSampler, uv, 0.0);
    let b = textureSampleLevel(incomingTex, linearSampler, uv, 0.0);
    let base = mix(a, b, prog);
    let bell = sin(prog * 3.14159265);
    let burn = max(0.0, 1.0 - length(uv - vec2<f32>(0.7 - prog * 0.4, 0.5)) * 1.25);
    outCol = vec4<f32>(base.rgb + vec3<f32>(1.0, 0.25, 0.08) * burn * bell * 0.95, base.a);
  } else if (abs(trCode - 7.0) < 0.5) {
    // 7: Glitch_RGB
    let bell = sin(prog * 3.14159265);
    let shift = bell * 0.028;
    let aR = textureSampleLevel(outgoingTex, linearSampler, clamp(uv + vec2<f32>(shift, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).r;
    let aG = textureSampleLevel(outgoingTex, linearSampler, uv, 0.0).g;
    let aB = textureSampleLevel(outgoingTex, linearSampler, clamp(uv - vec2<f32>(shift, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).b;
    let bR = textureSampleLevel(incomingTex, linearSampler, clamp(uv - vec2<f32>(shift, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).r;
    let bG = textureSampleLevel(incomingTex, linearSampler, uv, 0.0).g;
    let bB = textureSampleLevel(incomingTex, linearSampler, clamp(uv + vec2<f32>(shift, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).b;
    outCol = vec4<f32>(mix(vec3<f32>(aR, aG, aB), vec3<f32>(bR, bG, bB), prog), 1.0);
  } else if (abs(trCode - 8.0) < 0.5) {
    // 8: Slide_Push
    let uvA = vec2<f32>(uv.x + prog, uv.y);
    let uvB = vec2<f32>(uv.x - (1.0 - prog), uv.y);
    let a = sample_clamped(outgoingTex, uvA);
    let b = sample_clamped(incomingTex, uvB);
    outCol = select(b, a, uv.x < (1.0 - prog));
  } else if (abs(trCode - 9.0) < 0.5) {
    // 9: Smooth_Zoom
    let zoomOut = 1.0 + prog * 0.45;
    let zoomIn = 1.45 - prog * 0.45;
    let uvA = (uv - vec2<f32>(0.5)) / zoomOut + vec2<f32>(0.5);
    let uvB = (uv - vec2<f32>(0.5)) / zoomIn + vec2<f32>(0.5);
    let a = sample_clamped(outgoingTex, uvA);
    let b = sample_clamped(incomingTex, uvB);
    outCol = mix(a, b, prog);
  } else if (abs(trCode - 10.0) < 0.5) {
    // 10: Whip_Spin
    let angleA = prog * 1.5707963;
    let angleB = (prog - 1.0) * 1.5707963;
    let a = sample_clamped(outgoingTex, rotate_uv(uv, angleA));
    let b = sample_clamped(incomingTex, rotate_uv(uv, angleB));
    outCol = mix(a, b, prog);
  } else {
    // 11: Flip_3D (horizontal perspective squash around midpoint)
    let squash = max(0.02, abs(cos(prog * 3.14159265)));
    let flipUv = vec2<f32>((uv.x - 0.5) / squash + 0.5, uv.y);
    let sampleCol = select(
      sample_clamped(incomingTex, flipUv),
      sample_clamped(outgoingTex, flipUv),
      prog < 0.5
    );
    outCol = sampleCol;
  }

  // Optional watermark region soft border-inpaint pass
  let wmStr = u.params3.y;
  if (wmStr > 0.01 && u.params2.w > 0.005 && u.params3.x > 0.005) {
    let rx = u.params2.y;
    let ry = u.params2.z;
    let rw = u.params2.w;
    let rh = u.params3.x;
    if (uv.x >= rx && uv.x <= rx + rw && uv.y >= ry && uv.y <= ry + rh) {
      let localX = (uv.x - rx) / rw;
      let localY = (uv.y - ry) / rh;
      let topS = textureSampleLevel(outgoingTex, linearSampler, clamp(vec2<f32>(uv.x, ry - 0.01), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
      let botS = textureSampleLevel(outgoingTex, linearSampler, clamp(vec2<f32>(uv.x, ry + rh + 0.01), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
      let leftS = textureSampleLevel(outgoingTex, linearSampler, clamp(vec2<f32>(rx - 0.01, uv.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
      let rightS = textureSampleLevel(outgoingTex, linearSampler, clamp(vec2<f32>(rx + rw + 0.01, uv.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
      let horiz = mix(leftS, rightS, localX);
      let vert = mix(topS, botS, localY);
      let inpaint = (horiz + vert) * 0.5;
      let edgeDist = min(min(localX, 1.0 - localX), min(localY, 1.0 - localY));
      let featherAlpha = smoothstep(0.0, 0.25, edgeDist) * clamp(wmStr, 0.0, 1.0);
      outCol = vec4<f32>(mix(outCol.rgb, inpaint, featherAlpha), outCol.a);
    }
  }

  return vec4<f32>(clamp(outCol.rgb, vec3<f32>(0.0), vec3<f32>(1.0)), clamp(outCol.a, 0.0, 1.0));
}
