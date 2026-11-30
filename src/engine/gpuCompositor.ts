/**
 * WebGPU (with automatic WebGL2 and Canvas2D fallback) Compositor.
 * Renders multi-track video layers, on-canvas transforms, color grading
 * (exposure, contrast, saturation, temperature, glow), transitions, and text overlays.
 * Also provides live pixel readout for Pro Mode RGB Parade Waveform & Vectorscope!
 */

import { CompositorLayer, GpuCompositor } from '../core/adapters';
import { PreviewResolution } from '../core/otioSchema';

export type BrowserFrameSource = VideoFrame | ImageBitmap | HTMLCanvasElement;
export type BrowserCompositorLayer = CompositorLayer<BrowserFrameSource>;

const WGSL_SHADER = /* wgsl */ `
struct Uniforms {
  exposure: f32,
  contrast: f32,
  saturation: f32,
  temperature: f32,
  glow: f32,
  opacity: f32,
  pad0: f32,
  pad1: f32,
};

@group(0) @binding(0) var mySampler: sampler;
@group(0) @binding(1) var myTexture: texture_2d<f32>;
@group(0) @binding(2) var<uniform> u: Uniforms;

struct VertexOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) idx: u32) -> VertexOut {
  var positions = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0),
    vec2<f32>(-1.0, 1.0),  vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0)
  );
  var uvs = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 0.0),
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(1.0, 0.0)
  );
  var out: VertexOut;
  out.pos = vec4<f32>(positions[idx], 0.0, 1.0);
  out.uv = uvs[idx];
  return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4<f32> {
  var c = textureSample(myTexture, mySampler, in.uv);
  var rgb = c.rgb * pow(2.0, u.exposure);
  rgb = (rgb - 0.5) * u.contrast + 0.5;
  let luma = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3<f32>(luma), rgb, u.saturation);
  rgb.r = rgb.r + u.temperature * 0.14;
  rgb.b = rgb.b - u.temperature * 0.14;
  rgb = rgb + vec3<f32>(u.glow * 0.18 * smoothstep(0.5, 1.0, luma));
  return vec4<f32>(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)), c.a * u.opacity);
}
`;

const GLSL_VS = `#version 300 es
in vec2 aPos;
in vec2 aUv;
out vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const GLSL_FS = `#version 300 es
precision mediump float;
uniform sampler2D uTex;
uniform float uExposure;
uniform float uContrast;
uniform float uSaturation;
uniform float uTemperature;
uniform float uGlow;
uniform float uOpacity;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec4 c = texture(uTex, vUv);
  vec3 rgb = c.rgb * pow(2.0, uExposure);
  rgb = (rgb - 0.5) * uContrast + 0.5;
  float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3(luma), rgb, uSaturation);
  rgb.r += uTemperature * 0.14;
  rgb.b -= uTemperature * 0.14;
  rgb += vec3(uGlow * 0.22 * smoothstep(0.45, 1.0, luma));
  fragColor = vec4(clamp(rgb, 0.0, 1.0), c.a * uOpacity);
}`;

export class BrowserGpuCompositor implements GpuCompositor<HTMLCanvasElement, BrowserFrameSource> {
  public backend: 'webgpu' | 'webgl2' | 'canvas2d' = 'canvas2d';
  private canvas: HTMLCanvasElement | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private offscreenCompose: HTMLCanvasElement | null = null;
  private offscreenCtx: CanvasRenderingContext2D | null = null;

  // WebGL2 state
  private gl: WebGL2RenderingContext | null = null;
  private glProgram: WebGLProgram | null = null;
  private glTex: WebGLTexture | null = null;
  private glVao: WebGLVertexArrayObject | null = null;

  // WebGPU state
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private gpuDevice: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private gpuContext: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private gpuPipeline: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private gpuSampler: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private gpuUniformBuffer: any = null;

  private renderWidth = 960;
  private renderHeight = 540;

  async initialize(canvas: HTMLCanvasElement): Promise<'webgpu' | 'webgl2' | 'canvas2d'> {
    this.canvas = canvas;
    this.offscreenCompose = document.createElement('canvas');
    this.offscreenCompose.width = this.renderWidth;
    this.offscreenCompose.height = this.renderHeight;
    this.offscreenCtx = this.offscreenCompose.getContext('2d', { willReadFrequently: true });

    // 1. Attempt WebGPU first
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const nav = navigator as any;
      if (nav.gpu) {
        const adapter = await nav.gpu.requestAdapter();
        if (adapter) {
          const device = await adapter.requestDevice();
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const ctx = canvas.getContext('webgpu') as any;
          if (ctx) {
            const format = nav.gpu.getPreferredCanvasFormat();
            ctx.configure({ device, format, alphaMode: 'premultiplied' });
            const shaderModule = device.createShaderModule({ code: WGSL_SHADER });
            const pipeline = device.createRenderPipeline({
              layout: 'auto',
              vertex: { module: shaderModule, entryPoint: 'vs_main' },
              fragment: {
                module: shaderModule,
                entryPoint: 'fs_main',
                targets: [{ format }],
              },
              primitive: { topology: 'triangle-list' },
            });
            this.gpuDevice = device;
            this.gpuContext = ctx;
            this.gpuPipeline = pipeline;
            this.gpuSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
            this.gpuUniformBuffer = device.createBuffer({
              size: 32,
              usage: 0x0040 | 0x0008, // UNIFORM | COPY_DST
            });
            this.backend = 'webgpu';
            return 'webgpu';
          }
        }
      }
    } catch {
      // Proceed cleanly to WebGL2 fallback
    }

    // 2. Probe WebGL2 hardware acceleration on a throwaway canvas FIRST
    // (never lock the display canvas with a WebGL context if we are going to fall back to 2D!)
    let allowWebGL2 = false;
    try {
      const probeCanvas = document.createElement('canvas');
      probeCanvas.width = 4;
      probeCanvas.height = 4;
      const probeGl = probeCanvas.getContext('webgl2');
      if (probeGl) {
        const debugExt = probeGl.getExtension('WEBGL_debug_renderer_info');
        const renderer = debugExt
          ? String(probeGl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL) || '')
          : '';
        allowWebGL2 = !/swiftshader|llvmpipe|software/i.test(renderer);
        probeGl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    } catch {
      allowWebGL2 = false;
    }

    if (allowWebGL2) {
      try {
        const gl = canvas.getContext('webgl2', {
          alpha: false,
          antialias: false,
          preserveDrawingBuffer: true,
        });
        if (gl) {
          const vs = this.compileGlShader(gl, gl.VERTEX_SHADER, GLSL_VS);
          const fs = this.compileGlShader(gl, gl.FRAGMENT_SHADER, GLSL_FS);
          if (vs && fs) {
            const prog = gl.createProgram()!;
            gl.attachShader(prog, vs);
            gl.attachShader(prog, fs);
            gl.linkProgram(prog);
            if (gl.getProgramParameter(prog, gl.LINK_STATUS)) {
              const vao = gl.createVertexArray()!;
              gl.bindVertexArray(vao);
              const verts = new Float32Array([
                -1, -1, 0, 1,
                1, -1, 1, 1,
                -1, 1, 0, 0,
                -1, 1, 0, 0,
                1, -1, 1, 1,
                1, 1, 1, 0,
              ]);
              const vbo = gl.createBuffer();
              gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
              gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
              const posLoc = gl.getAttribLocation(prog, 'aPos');
              const uvLoc = gl.getAttribLocation(prog, 'aUv');
              gl.enableVertexAttribArray(posLoc);
              gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 16, 0);
              gl.enableVertexAttribArray(uvLoc);
              gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 16, 8);

              const tex = gl.createTexture();
              gl.bindTexture(gl.TEXTURE_2D, tex);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

              this.gl = gl;
              this.glProgram = prog;
              this.glVao = vao;
              this.glTex = tex;
              this.backend = 'webgl2';
              return 'webgl2';
            }
          }
        }
      } catch {
        // Proceed to Canvas2D fallback
      }
    }

    // 3. Universal Canvas2D compositor fallback
    this.ctx2d = canvas.getContext('2d', { willReadFrequently: true });
    this.backend = 'canvas2d';
    return 'canvas2d';
  }

  private compileGlShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  resize(width: number, height: number, resolution: PreviewResolution): void {
    const factor = resolution === '1/4' ? 0.25 : resolution === '1/2' ? 0.5 : 1;
    this.renderWidth = Math.max(240, Math.round(width * factor));
    this.renderHeight = Math.max(135, Math.round(height * factor));
    if (this.canvas) {
      if (this.canvas.width !== this.renderWidth || this.canvas.height !== this.renderHeight) {
        this.canvas.width = this.renderWidth;
        this.canvas.height = this.renderHeight;
      }
    }
    if (this.offscreenCompose) {
      if (
        this.offscreenCompose.width !== this.renderWidth ||
        this.offscreenCompose.height !== this.renderHeight
      ) {
        this.offscreenCompose.width = this.renderWidth;
        this.offscreenCompose.height = this.renderHeight;
      }
    }
  }

  renderFrame(
    layers: BrowserCompositorLayer[],
    clearColor: [number, number, number, number] = [0.06, 0.07, 0.09, 1]
  ): void {
    if (!this.canvas || !this.offscreenCompose || !this.offscreenCtx) return;
    const w = this.renderWidth;
    const h = this.renderHeight;
    const ctx = this.offscreenCtx;

    // 1. Compose multi-track stack onto offscreen buffer with exact transforms, transitions & captions
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = `rgba(${Math.round(clearColor[0] * 255)}, ${Math.round(
      clearColor[1] * 255
    )}, ${Math.round(clearColor[2] * 255)}, ${clearColor[3]})`;
    ctx.fillRect(0, 0, w, h);

    const sorted = [...layers].sort((a, b) => a.zIndex - b.zIndex);
    let primaryColorLayer: BrowserCompositorLayer | null = null;

    for (const layer of sorted) {
      if (!primaryColorLayer && !layer.textOverlay) {
        primaryColorLayer = layer;
      }

      ctx.save();
      const alpha = Math.max(0, Math.min(1, layer.opacity * (layer.transitionAlpha ?? 1)));
      ctx.globalAlpha = alpha;

      // Apply transform around frame center
      const tx = w / 2 + layer.positionX * w * 0.5;
      const ty = h / 2 + layer.positionY * h * 0.5;
      ctx.translate(tx, ty);
      ctx.rotate((layer.rotationDeg * Math.PI) / 180);
      ctx.scale(layer.scaleX, layer.scaleY);

      if (layer.textOverlay) {
        const txt = layer.textOverlay;
        const scaledFont = Math.max(12, Math.round((txt.fontSize / 1080) * h));
        ctx.font = `700 ${scaledFont}px "Plus Jakarta Sans", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const metrics = ctx.measureText(txt.text);
        const padX = scaledFont * 0.65;
        const padY = scaledFont * 0.35;
        const boxW = Math.min(w * 0.9, metrics.width + padX * 2);
        const boxH = scaledFont + padY * 2;
        const yOff = (txt.positionY - 0.5) * h;

        ctx.fillStyle = txt.backgroundColor;
        ctx.beginPath();
        ctx.roundRect(-boxW / 2, yOff - boxH / 2, boxW, boxH, Math.max(4, scaledFont * 0.25));
        ctx.fill();

        ctx.fillStyle = txt.color;
        ctx.fillText(txt.text, 0, yOff, w * 0.86);
      } else {
        // Apply per-layer color grading when in Canvas2D mode
        if (this.backend === 'canvas2d') {
          const bright = Math.max(0.2, Math.pow(2, layer.exposure) * (1 + layer.glow * 0.14));
          const contrast = Math.max(0.2, layer.contrast);
          const sat = Math.max(0, layer.saturation);
          const sepia = layer.temperature > 0 ? Math.min(0.45, layer.temperature * 0.4) : 0;
          const hue = layer.temperature < 0 ? layer.temperature * 24 : 0;
          ctx.filter = `brightness(${bright.toFixed(2)}) contrast(${contrast.toFixed(
            2
          )}) saturate(${sat.toFixed(2)}) sepia(${sepia.toFixed(2)}) hue-rotate(${hue.toFixed(0)}deg)`;
        }
        ctx.drawImage(layer.source as CanvasImageSource, -w / 2, -h / 2, w, h);
        ctx.filter = 'none';

        if (layer.glow > 0.02 && this.backend === 'canvas2d') {
          ctx.globalCompositeOperation = 'screen';
          ctx.globalAlpha = Math.min(0.45, layer.glow * 0.35) * alpha;
          ctx.drawImage(layer.source as CanvasImageSource, -w / 2, -h / 2, w, h);
          ctx.globalCompositeOperation = 'source-over';
        }
      }
      ctx.restore();
    }
    ctx.restore();

    // 2. Present via active hardware backend (WebGPU -> WebGL2 -> Canvas2D)
    const grade = primaryColorLayer || {
      exposure: 0,
      contrast: 1,
      saturation: 1,
      temperature: 0,
      glow: 0,
      opacity: 1,
    };

    if (this.backend === 'webgpu' && this.gpuDevice && this.gpuContext && this.gpuPipeline) {
      try {
        const tex = this.gpuDevice.createTexture({
          size: [w, h, 1],
          format: 'rgba8unorm',
          usage: 0x04 | 0x02 | 0x10, // TEXTURE_BINDING | COPY_DST | RENDER_ATTACHMENT
        });
        this.gpuDevice.queue.copyExternalImageToTexture(
          { source: this.offscreenCompose },
          { texture: tex },
          [w, h]
        );
        const uniforms = new Float32Array([
          grade.exposure,
          grade.contrast,
          grade.saturation,
          grade.temperature,
          grade.glow,
          1.0,
          0,
          0,
        ]);
        this.gpuDevice.queue.writeBuffer(this.gpuUniformBuffer, 0, uniforms);

        const bindGroup = this.gpuDevice.createBindGroup({
          layout: this.gpuPipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: this.gpuSampler },
            { binding: 1, resource: tex.createView() },
            { binding: 2, resource: { buffer: this.gpuUniformBuffer } },
          ],
        });

        const encoder = this.gpuDevice.createCommandEncoder();
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: this.gpuContext.getCurrentTexture().createView(),
              clearValue: { r: 0.06, g: 0.07, b: 0.09, a: 1 },
              loadOp: 'clear',
              storeOp: 'store',
            },
          ],
        });
        pass.setPipeline(this.gpuPipeline);
        pass.setBindGroup(0, bindGroup);
        pass.draw(6);
        pass.end();
        this.gpuDevice.queue.submit([encoder.finish()]);
        tex.destroy();
        return;
      } catch {
        // Fall through cleanly if GPU device lost
      }
    }

    if (this.backend === 'webgl2' && this.gl && this.glProgram && this.glTex && this.glVao) {
      const gl = this.gl;
      gl.viewport(0, 0, w, h);
      gl.useProgram(this.glProgram);
      gl.bindVertexArray(this.glVao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.glTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.offscreenCompose);
      gl.uniform1i(gl.getUniformLocation(this.glProgram, 'uTex'), 0);
      gl.uniform1f(gl.getUniformLocation(this.glProgram, 'uExposure'), grade.exposure);
      gl.uniform1f(gl.getUniformLocation(this.glProgram, 'uContrast'), grade.contrast);
      gl.uniform1f(gl.getUniformLocation(this.glProgram, 'uSaturation'), grade.saturation);
      gl.uniform1f(gl.getUniformLocation(this.glProgram, 'uTemperature'), grade.temperature);
      gl.uniform1f(gl.getUniformLocation(this.glProgram, 'uGlow'), grade.glow);
      gl.uniform1f(gl.getUniformLocation(this.glProgram, 'uOpacity'), 1.0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      return;
    }

    if (this.ctx2d) {
      this.ctx2d.clearRect(0, 0, w, h);
      this.ctx2d.drawImage(this.offscreenCompose, 0, 0, w, h);
    }
  }

  /** Fast downsampled pixel buffer for live Pro Mode RGB Parade Waveform & Vectorscope. */
  readPixelsForScopes(): Uint8ClampedArray | null {
    if (!this.offscreenCtx || !this.offscreenCompose) return null;
    try {
      const sw = 120;
      const sh = 68;
      const sampleCanvas = document.createElement('canvas');
      sampleCanvas.width = sw;
      sampleCanvas.height = sh;
      const sctx = sampleCanvas.getContext('2d');
      if (!sctx) return null;
      sctx.drawImage(this.offscreenCompose, 0, 0, sw, sh);
      return sctx.getImageData(0, 0, sw, sh).data;
    } catch {
      return null;
    }
  }

  getCompositeCanvas(): HTMLCanvasElement | null {
    return this.offscreenCompose;
  }

  dispose(): void {
    if (this.gl && this.glTex) {
      this.gl.deleteTexture(this.glTex);
    }
    this.gpuDevice?.destroy?.();
    this.canvas = null;
    this.ctx2d = null;
    this.gl = null;
    this.gpuDevice = null;
  }
}
