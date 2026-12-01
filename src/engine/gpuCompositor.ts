/**
 * WebGPU (with automatic WebGL2 and Canvas2D fallback) Compositor.
 * Renders multi-track video layers, on-canvas transforms, color grading
 * (exposure, contrast, saturation, temperature, glow), transitions, and text overlays.
 * Also provides live pixel readout for Pro Mode RGB Parade Waveform & Vectorscope!
 */

import { CompositorLayer, GpuCompositor } from '../core/adapters';
import { CubeLutData, sampleCubeLut } from '../core/cubeLut';
import { ClipMaskSettings, PreviewResolution } from '../core/otioSchema';
import { WatermarkRemovalRegion } from '../core/watermarkRemoval';
import {
  NTK_COMPOSITOR_WGSL,
  WGSL_FULL_UNIFORM_BYTE_LENGTH,
  packFullWgslUniforms,
  packLut3dRgba8,
} from '../core/wgslPipeline';

export type BrowserFrameSource = VideoFrame | ImageBitmap | HTMLCanvasElement;
export type BrowserCompositorLayer = CompositorLayer<BrowserFrameSource>;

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
  private glVbo: WebGLBuffer | null = null;

  // WebGPU state (cached across frames to avoid per-frame texture/bindGroup leaks)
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
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private gpuLut3dTexture: any = null;
  private gpuLut3dCacheKey: string = '';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private gpuFrameTexture: any = null;
  private gpuFrameTexWidth = 0;
  private gpuFrameTexHeight = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private gpuBindGroup: any = null;
  private gpuBindGroupKey = '';

  private renderWidth = 960;
  private renderHeight = 540;
  private grainTile: HTMLCanvasElement | null = null;
  private lutScratch: HTMLCanvasElement | null = null;
  private lutScratchCtx: CanvasRenderingContext2D | null = null;
  private maskScratch: HTMLCanvasElement | null = null;
  private maskScratchCtx: CanvasRenderingContext2D | null = null;
  private wmScratch: HTMLCanvasElement | null = null;
  private wmScratchCtx: CanvasRenderingContext2D | null = null;
  private scopeCanvas: HTMLCanvasElement | null = null;
  private scopeCtx: CanvasRenderingContext2D | null = null;
  private frameCounter = 0;

  private releaseWebGpuResources(): void {
    try {
      this.gpuFrameTexture?.destroy?.();
    } catch { /* noop */ }
    try {
      this.gpuLut3dTexture?.destroy?.();
    } catch { /* noop */ }
    try {
      this.gpuUniformBuffer?.destroy?.();
    } catch { /* noop */ }
    this.gpuFrameTexture = null;
    this.gpuFrameTexWidth = 0;
    this.gpuFrameTexHeight = 0;
    this.gpuBindGroup = null;
    this.gpuBindGroupKey = '';
    this.gpuLut3dTexture = null;
    this.gpuLut3dCacheKey = '';
    this.gpuUniformBuffer = null;
    this.gpuPipeline = null;
    this.gpuSampler = null;
    this.gpuContext = null;
    this.gpuDevice = null;
  }

  private ensureWebGpuFrameResources(
    w: number,
    h: number,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    lutTex: any
  ): { tex: unknown; bindGroup: unknown } | null {
    if (!this.gpuDevice || !this.gpuPipeline || !this.gpuSampler || !this.gpuUniformBuffer || !lutTex) {
      return null;
    }
    if (!this.gpuFrameTexture || this.gpuFrameTexWidth !== w || this.gpuFrameTexHeight !== h) {
      try {
        this.gpuFrameTexture?.destroy?.();
      } catch { /* noop */ }
      this.gpuFrameTexture = this.gpuDevice.createTexture({
        size: [w, h, 1],
        format: 'rgba8unorm',
        usage: 0x04 | 0x02 | 0x10, // TEXTURE_BINDING | COPY_DST | RENDER_ATTACHMENT
      });
      this.gpuFrameTexWidth = w;
      this.gpuFrameTexHeight = h;
      this.gpuBindGroup = null;
      this.gpuBindGroupKey = '';
    }

    const bgKey = `${w}x${h}:${this.gpuLut3dCacheKey}`;
    if (!this.gpuBindGroup || this.gpuBindGroupKey !== bgKey) {
      this.gpuBindGroup = this.gpuDevice.createBindGroup({
        layout: this.gpuPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.gpuSampler },
          { binding: 1, resource: this.gpuFrameTexture.createView() },
          { binding: 2, resource: lutTex.createView({ dimension: '3d' }) },
          { binding: 3, resource: { buffer: this.gpuUniformBuffer } },
        ],
      });
      this.gpuBindGroupKey = bgKey;
    }

    return { tex: this.gpuFrameTexture, bindGroup: this.gpuBindGroup };
  }

  private ensureWebGpuLutTexture(lut: CubeLutData | null): unknown {
    if (!this.gpuDevice) return null;
    const key = lut ? `${lut.id}:${lut.size}` : '__identity_2x2x2__';
    if (this.gpuLut3dTexture && this.gpuLut3dCacheKey === key) {
      return this.gpuLut3dTexture;
    }
    this.gpuLut3dTexture?.destroy?.();
    const packed = packLut3dRgba8(lut);
    const n = packed.size;
    const tex = this.gpuDevice.createTexture({
      size: [n, n, n],
      dimension: '3d',
      format: 'rgba8unorm',
      usage: 0x04 | 0x02, // TEXTURE_BINDING | COPY_DST
    });
    this.gpuDevice.queue.writeTexture(
      { texture: tex },
      packed.data,
      { bytesPerRow: n * 4, rowsPerImage: n },
      { width: n, height: n, depthOrArrayLayers: n }
    );
    this.gpuLut3dTexture = tex;
    this.gpuLut3dCacheKey = key;
    return tex;
  }

  private applyCanvas2dMask(mask: ClipMaskSettings, w: number, h: number): void {
    if (!this.offscreenCompose || !this.offscreenCtx || !mask.enabled) return;
    if (!this.maskScratch) {
      this.maskScratch = document.createElement('canvas');
      this.maskScratchCtx = this.maskScratch.getContext('2d');
    }
    if (!this.maskScratch || !this.maskScratchCtx) return;
    if (this.maskScratch.width !== w || this.maskScratch.height !== h) {
      this.maskScratch.width = w;
      this.maskScratch.height = h;
    }
    const mctx = this.maskScratchCtx;
    mctx.save();
    mctx.setTransform(1, 0, 0, 1, 0, 0);
    mctx.clearRect(0, 0, w, h);

    // Draw feathered alpha shape
    const cx = mask.centerX * w;
    const cy = mask.centerY * h;
    const rw = Math.max(8, (mask.width * w) / 2);
    const rh = Math.max(8, (mask.height * h) / 2);
    const blurPx = Math.round(mask.feather * Math.min(w, h) * 0.12);

    if (mask.invert) {
      mctx.fillStyle = '#ffffff';
      mctx.fillRect(0, 0, w, h);
      mctx.globalCompositeOperation = 'destination-out';
    } else {
      mctx.fillStyle = '#ffffff';
    }

    if (blurPx > 0) {
      mctx.filter = `blur(${blurPx}px)`;
    }

    mctx.translate(cx, cy);
    mctx.rotate((mask.rotationDeg * Math.PI) / 180);
    mctx.beginPath();
    if (mask.shape === 'circle') {
      mctx.ellipse(0, 0, rw, rh, 0, 0, Math.PI * 2);
    } else if (mask.shape === 'rectangle') {
      mctx.rect(-rw, -rh, rw * 2, rh * 2);
    } else {
      // Linear half-plane mask
      mctx.rect(-w * 2, 0, w * 4, h * 2);
    }
    mctx.fill();
    mctx.filter = 'none';
    mctx.restore();

    // Composite offscreen image cleanly through the feathered mask onto dark backdrop
    const ctx = this.offscreenCtx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(this.maskScratch, 0, 0, w, h);
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#090b0f';
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  /**
   * Real pixel-level non-destructive Watermark / Logo Removal executed on the composed
   * video buffer before upper text overlays and final WebGPU/WebGL2/Canvas2D presentation
   * (so both live preview and exported video remove watermarks identically).
   */
  private applyWatermarkRemovalRegions(
    regions: WatermarkRemovalRegion[],
    w: number,
    h: number
  ): void {
    if (!this.offscreenCompose || !this.offscreenCtx || regions.length === 0) return;
    const ctx = this.offscreenCtx;

    if (!this.wmScratch) {
      this.wmScratch = document.createElement('canvas');
      this.wmScratchCtx = this.wmScratch.getContext('2d', { willReadFrequently: true });
    }
    const scratch = this.wmScratch;
    const sctx = this.wmScratchCtx;
    if (!scratch || !sctx) return;

    for (const region of regions) {
      if (!region.enabled || region.strength <= 0.01) continue;
      const rx = Math.max(0, Math.min(w - 4, Math.round(region.x * w)));
      const ry = Math.max(0, Math.min(h - 4, Math.round(region.y * h)));
      const rw = Math.max(4, Math.min(w - rx, Math.round(region.width * w)));
      const rh = Math.max(4, Math.min(h - ry, Math.round(region.height * h)));
      const strength = Math.max(0, Math.min(1, region.strength));
      const featherPx = Math.max(1, Math.round(Math.min(rw, rh) * Math.max(0.05, region.feather * 0.42)));

      if (region.mode === 'blur') {
        if (scratch.width !== w || scratch.height !== h) {
          scratch.width = w;
          scratch.height = h;
        }
        sctx.save();
        sctx.setTransform(1, 0, 0, 1, 0, 0);
        sctx.clearRect(0, 0, w, h);
        const blurPx = Math.max(6, Math.round(Math.min(rw, rh) * (0.28 + strength * 0.35)));
        sctx.filter = `blur(${blurPx}px)`;
        sctx.drawImage(this.offscreenCompose, 0, 0, w, h);
        sctx.filter = 'none';
        sctx.restore();

        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = strength;
        ctx.beginPath();
        ctx.roundRect(rx, ry, rw, rh, Math.min(featherPx, rw / 2, rh / 2));
        ctx.clip();
        ctx.drawImage(scratch, 0, 0, w, h);
        ctx.restore();
      } else if (region.mode === 'clone') {
        // Pick the cleanest adjacent in-bounds patch outside the watermark box
        let sx = rx;
        let sy = ry - rh - 4;
        if (sy < 0) {
          sy = ry;
          sx = rx - rw - 4;
        }
        if (sx < 0) {
          sx = rx;
          sy = ry + rh + 4;
        }
        if (sy + rh > h) {
          sy = ry;
          sx = rx + rw + 4;
        }
        sx = Math.max(0, Math.min(w - rw, sx));
        sy = Math.max(0, Math.min(h - rh, sy));

        if (scratch.width !== rw || scratch.height !== rh) {
          scratch.width = rw;
          scratch.height = rh;
        }
        sctx.save();
        sctx.setTransform(1, 0, 0, 1, 0, 0);
        sctx.clearRect(0, 0, rw, rh);
        sctx.drawImage(this.offscreenCompose, sx, sy, rw, rh, 0, 0, rw, rh);
        sctx.restore();

        // Apply feathered edge blend on cloned patch
        const patchData = sctx.getImageData(0, 0, rw, rh);
        const destData = ctx.getImageData(rx, ry, rw, rh);
        const pd = patchData.data;
        const dd = destData.data;
        for (let py = 0; py < rh; py++) {
          const fy = Math.min(1, (py + 1) / featherPx, (rh - py) / featherPx);
          for (let px = 0; px < rw; px++) {
            const fx = Math.min(1, (px + 1) / featherPx, (rw - px) / featherPx);
            const a = Math.min(fx, fy) * strength;
            const invA = 1 - a;
            const i = (py * rw + px) * 4;
            dd[i] = Math.round(dd[i] * invA + pd[i] * a);
            dd[i + 1] = Math.round(dd[i + 1] * invA + pd[i + 1] * a);
            dd[i + 2] = Math.round(dd[i + 2] * invA + pd[i + 2] * a);
          }
        }
        ctx.putImageData(destData, rx, ry);
      } else {
        // Smart Inpaint: smooth edge-weighted inverse-distance border interpolation
        const pad = 4;
        const bx = Math.max(0, rx - pad);
        const by = Math.max(0, ry - pad);
        const bw = Math.min(w - bx, rw + (rx - bx) + pad);
        const bh = Math.min(h - by, rh + (ry - by) + pad);
        const img = ctx.getImageData(bx, by, bw, bh);
        const d = img.data;

        const ix0 = rx - bx;
        const iy0 = ry - by;
        const hasTop = iy0 > 0;
        const hasBottom = iy0 + rh < bh;
        const hasLeft = ix0 > 0;
        const hasRight = ix0 + rw < bw;

        const sample = (x: number, y: number): [number, number, number] => {
          const cx = Math.max(0, Math.min(bw - 1, x));
          const cy = Math.max(0, Math.min(bh - 1, y));
          const idx = (cy * bw + cx) * 4;
          return [d[idx], d[idx + 1], d[idx + 2]];
        };

        // Pre-copy source border samples so interior writes never contaminate reads
        const topRow: Array<[number, number, number]> = [];
        const botRow: Array<[number, number, number]> = [];
        const leftCol: Array<[number, number, number]> = [];
        const rightCol: Array<[number, number, number]> = [];

        for (let px = 0; px < rw; px++) {
          const gx = ix0 + px;
          const t1 = sample(gx, iy0 - 1);
          const t2 = sample(gx, Math.max(0, iy0 - 2));
          topRow.push([(t1[0] + t2[0]) * 0.5, (t1[1] + t2[1]) * 0.5, (t1[2] + t2[2]) * 0.5]);
          const b1 = sample(gx, iy0 + rh);
          const b2 = sample(gx, Math.min(bh - 1, iy0 + rh + 1));
          botRow.push([(b1[0] + b2[0]) * 0.5, (b1[1] + b2[1]) * 0.5, (b1[2] + b2[2]) * 0.5]);
        }
        for (let py = 0; py < rh; py++) {
          const gy = iy0 + py;
          const l1 = sample(ix0 - 1, gy);
          const l2 = sample(Math.max(0, ix0 - 2), gy);
          leftCol.push([(l1[0] + l2[0]) * 0.5, (l1[1] + l2[1]) * 0.5, (l1[2] + l2[2]) * 0.5]);
          const r1 = sample(ix0 + rw, gy);
          const r2 = sample(Math.min(bw - 1, ix0 + rw + 1), gy);
          rightCol.push([(r1[0] + r2[0]) * 0.5, (r1[1] + r2[1]) * 0.5, (r1[2] + r2[2]) * 0.5]);
        }

        for (let py = 0; py < rh; py++) {
          const fy = Math.min(1, (py + 1) / featherPx, (rh - py) / featherPx);
          const dTop = py + 1;
          const dBot = rh - py;
          for (let px = 0; px < rw; px++) {
            const fx = Math.min(1, (px + 1) / featherPx, (rw - px) / featherPx);
            const dLeft = px + 1;
            const dRight = rw - px;

            let rSum = 0;
            let gSum = 0;
            let bSum = 0;
            let wSum = 0;

            if (hasTop) {
              const wt = 1 / (dTop * dTop);
              rSum += topRow[px][0] * wt;
              gSum += topRow[px][1] * wt;
              bSum += topRow[px][2] * wt;
              wSum += wt;
            }
            if (hasBottom) {
              const wb = 1 / (dBot * dBot);
              rSum += botRow[px][0] * wb;
              gSum += botRow[px][1] * wb;
              bSum += botRow[px][2] * wb;
              wSum += wb;
            }
            if (hasLeft) {
              const wl = 1 / (dLeft * dLeft);
              rSum += leftCol[py][0] * wl;
              gSum += leftCol[py][1] * wl;
              bSum += leftCol[py][2] * wl;
              wSum += wl;
            }
            if (hasRight) {
              const wr = 1 / (dRight * dRight);
              rSum += rightCol[py][0] * wr;
              gSum += rightCol[py][1] * wr;
              bSum += rightCol[py][2] * wr;
              wSum += wr;
            }

            if (wSum > 0) {
              const a = Math.min(fx, fy) * strength;
              const invA = 1 - a;
              const idx = ((iy0 + py) * bw + (ix0 + px)) * 4;
              d[idx] = Math.round(d[idx] * invA + (rSum / wSum) * a);
              d[idx + 1] = Math.round(d[idx + 1] * invA + (gSum / wSum) * a);
              d[idx + 2] = Math.round(d[idx + 2] * invA + (bSum / wSum) * a);
            }
          }
        }
        ctx.putImageData(img, bx, by);
      }
    }
  }

  private ensureGrainTile(): HTMLCanvasElement | null {
    if (this.grainTile) return this.grainTile;
    try {
      const tile = document.createElement('canvas');
      tile.width = 128;
      tile.height = 128;
      const gctx = tile.getContext('2d');
      if (!gctx) return null;
      const img = gctx.createImageData(128, 128);
      let seed = 1337;
      for (let i = 0; i < img.data.length; i += 4) {
        seed = (seed * 16807) % 2147483647;
        const v = seed & 255;
        img.data[i] = v;
        img.data[i + 1] = v;
        img.data[i + 2] = v;
        img.data[i + 3] = 255;
      }
      gctx.putImageData(img, 0, 0);
      this.grainTile = tile;
      return tile;
    } catch {
      return null;
    }
  }

  private applyCubeLutToOffscreen(lut: CubeLutData, intensity: number): void {
    if (!this.offscreenCompose || !this.offscreenCtx || intensity <= 0.01) return;
    const w = this.renderWidth;
    const h = this.renderHeight;
    // Cap LUT sampling width to 360px for smooth 60fps real-time playback & scrubbing
    const lw = Math.min(w, 360);
    const lh = Math.max(1, Math.round((lw / Math.max(1, w)) * h));
    if (!this.lutScratch) {
      this.lutScratch = document.createElement('canvas');
      this.lutScratchCtx = this.lutScratch.getContext('2d', { willReadFrequently: true });
    }
    if (!this.lutScratch || !this.lutScratchCtx) return;
    if (this.lutScratch.width !== lw || this.lutScratch.height !== lh) {
      this.lutScratch.width = lw;
      this.lutScratch.height = lh;
    }
    this.lutScratchCtx.drawImage(this.offscreenCompose, 0, 0, lw, lh);
    const imgData = this.lutScratchCtx.getImageData(0, 0, lw, lh);
    const d = imgData.data;
    const inv255 = 1 / 255;
    const k = Math.max(0, Math.min(1, intensity));
    const invK = 1 - k;
    for (let i = 0; i < d.length; i += 4) {
      const r0 = d[i] * inv255;
      const g0 = d[i + 1] * inv255;
      const b0 = d[i + 2] * inv255;
      const [lr, lg, lb] = sampleCubeLut(lut, r0, g0, b0);
      d[i] = Math.round((r0 * invK + lr * k) * 255);
      d[i + 1] = Math.round((g0 * invK + lg * k) * 255);
      d[i + 2] = Math.round((b0 * invK + lb * k) * 255);
    }
    this.lutScratchCtx.putImageData(imgData, 0, 0);
    this.offscreenCtx.save();
    this.offscreenCtx.setTransform(1, 0, 0, 1, 0, 0);
    this.offscreenCtx.globalAlpha = 1;
    this.offscreenCtx.drawImage(this.lutScratch, 0, 0, w, h);
    this.offscreenCtx.restore();
  }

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
            const shaderModule = device.createShaderModule({ code: NTK_COMPOSITOR_WGSL });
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
            this.gpuSampler = device.createSampler({
              magFilter: 'linear',
              minFilter: 'linear',
              addressModeU: 'clamp-to-edge',
              addressModeV: 'clamp-to-edge',
              addressModeW: 'clamp-to-edge',
            });
            this.gpuUniformBuffer = device.createBuffer({
              size: WGSL_FULL_UNIFORM_BYTE_LENGTH,
              usage: 0x0040 | 0x0008, // UNIFORM | COPY_DST
            });
            this.ensureWebGpuLutTexture(null);
            // Recover gracefully to Canvas2D if the GPU device is lost (e.g., tab backgrounded or driver reset)
            device.lost?.then?.(() => {
              if (this.gpuDevice === device) {
                this.releaseWebGpuResources();
                if (this.canvas && !this.ctx2d) {
                  this.ctx2d = this.canvas.getContext('2d', { willReadFrequently: true });
                }
                this.backend = 'canvas2d';
              }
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
              this.glVbo = vbo;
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
    let activePostFxLayer: BrowserCompositorLayer | null = null;
    let activeTransitionFx: { type: NonNullable<BrowserCompositorLayer['transitionType']>; progress: number } | null = null;
    this.frameCounter = (this.frameCounter + 1) % 60000;

    for (const layer of sorted) {
      if (!primaryColorLayer && !layer.textOverlay) {
        primaryColorLayer = layer;
      }
      if (!layer.textOverlay && (layer.activeLut || layer.vignette || layer.grain || layer.tintOverlay)) {
        activePostFxLayer = layer;
      }
      if (layer.transitionType && layer.transitionProgress !== undefined) {
        activeTransitionFx = { type: layer.transitionType, progress: layer.transitionProgress };
      }

      ctx.save();
      const tType = layer.transitionType;
      const tProg = layer.transitionProgress ?? 0;
      const isInc = Boolean(layer.isIncomingTransition);

      // Compute transition-specific alpha & geometric transforms for all 12 built-in transitions
      let alpha = Math.max(0, Math.min(1, layer.opacity * (layer.transitionAlpha ?? 1)));
      let extraTx = 0;
      let extraTy = 0;
      let extraScaleX = 1;
      let extraScaleY = 1;
      let extraRotDeg = 0;

      if (tType && layer.transitionProgress !== undefined) {
        const eased = tProg < 0.5 ? 2 * tProg * tProg : 1 - Math.pow(-2 * tProg + 2, 2) / 2;
        if (tType === 'Dip_To_Black' || tType === 'Dip_To_White') {
          alpha = layer.opacity * (isInc ? Math.max(0, (tProg - 0.5) * 2) : Math.max(0, (0.5 - tProg) * 2));
        } else if (tType === 'Wipe_Left') {
          alpha = layer.opacity;
          if (isInc) {
            const cutX = w * (1 - eased);
            ctx.beginPath();
            ctx.rect(cutX, 0, w - cutX, h);
            ctx.clip();
          }
        } else if (tType === 'Slide_Push') {
          alpha = layer.opacity;
          extraTx = isInc ? (1 - eased) * w : -eased * w;
        } else if (tType === 'Smooth_Zoom') {
          const punch = isInc ? 1.42 - eased * 0.42 : 1 + eased * 0.45;
          extraScaleX = punch;
          extraScaleY = punch;
        } else if (tType === 'Whip_Spin') {
          extraRotDeg = isInc ? (1 - eased) * -90 : eased * 90;
          const spinScale = 1 + Math.sin(tProg * Math.PI) * 0.25;
          extraScaleX = spinScale;
          extraScaleY = spinScale;
        } else if (tType === 'Flip_3D') {
          const angle = tProg * Math.PI;
          const cosVal = Math.cos(angle);
          if ((!isInc && cosVal < 0) || (isInc && cosVal >= 0)) {
            alpha = 0;
          } else {
            alpha = layer.opacity;
            extraScaleX = Math.max(0.04, Math.abs(cosVal));
            extraScaleY = 1 - Math.sin(angle) * 0.08;
          }
        } else if (tType === 'Glitch_RGB') {
          const jitter = Math.sin(tProg * 42) * Math.sin(tProg * Math.PI) * w * 0.03;
          extraTx = isInc ? -jitter : jitter;
        } else if (tType === 'Audio_Sweep') {
          extraScaleX = 1 + Math.sin(tProg * Math.PI) * 0.08;
          extraScaleY = 1 + Math.sin(tProg * Math.PI) * 0.08;
        }
      }

      if (alpha <= 0.002) {
        ctx.restore();
        continue;
      }
      ctx.globalAlpha = alpha;

      // Apply transform around frame center
      const tx = w / 2 + layer.positionX * w * 0.5 + extraTx;
      const ty = h / 2 + layer.positionY * h * 0.5 + extraTy;
      ctx.translate(tx, ty);
      ctx.rotate(((layer.rotationDeg + extraRotDeg) * Math.PI) / 180);
      ctx.scale(layer.scaleX * extraScaleX, layer.scaleY * extraScaleY);

      if (layer.textOverlay) {
        const txt = layer.textOverlay;
        const lf = txt.localFrame ?? 20;
        const anim = txt.animation ?? 'none';

        let textScale = 1;
        let textYOffset = 0;
        let textAlpha = 1;
        if (anim === 'kinetic-pop') {
          const t = Math.min(1, lf / 10);
          textScale = 0.65 + (1 - Math.pow(1 - t, 3)) * 0.35 + Math.sin(t * Math.PI) * 0.08;
        } else if (anim === 'slide-up') {
          const t = Math.min(1, lf / 12);
          textYOffset = (1 - (1 - Math.pow(1 - t, 3))) * h * 0.08;
          textAlpha = t;
        } else if (anim === 'cinema-fade') {
          textAlpha = Math.min(1, lf / 18);
        } else if (anim === 'karaoke-highlight') {
          const pulse = 1 + Math.sin(lf * 0.25) * 0.025;
          textScale = pulse;
        }

        ctx.globalAlpha *= textAlpha;
        const scaledFont = Math.max(12, Math.round((txt.fontSize / 1080) * h));
        ctx.font = `700 ${scaledFont}px "Plus Jakarta Sans", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const metrics = ctx.measureText(txt.text);
        const padX = scaledFont * 0.65;
        const padY = scaledFont * 0.35;
        const boxW = Math.min(w * 0.9, metrics.width + padX * 2);
        const boxH = scaledFont + padY * 2;
        const yOff = (txt.positionY - 0.5) * h + textYOffset;

        ctx.save();
        ctx.translate(0, yOff);
        ctx.scale(textScale, textScale);

        ctx.fillStyle = txt.backgroundColor;
        ctx.beginPath();
        ctx.roundRect(-boxW / 2, -boxH / 2, boxW, boxH, Math.max(4, scaledFont * 0.25));
        ctx.fill();

        ctx.fillStyle = txt.color;
        ctx.fillText(txt.text, 0, 0, w * 0.86);
        ctx.restore();
      } else {
        // Apply per-layer color grading + clarity/sharpen boost
        const buildColorFilter = () => {
          const sharpenBoost = (layer.sharpen ?? 0) * 0.22;
          if (this.backend !== 'canvas2d') {
            return sharpenBoost > 0.01 ? `contrast(${(1 + sharpenBoost).toFixed(2)})` : 'none';
          }
          const bright = Math.max(0.2, Math.pow(2, layer.exposure) * (1 + layer.glow * 0.14));
          const contrast = Math.max(0.2, layer.contrast * (1 + sharpenBoost));
          const sat = Math.max(0, layer.saturation);
          const sepia = layer.temperature > 0 ? Math.min(0.45, layer.temperature * 0.4) : 0;
          const hue = layer.temperature < 0 ? layer.temperature * 24 : 0;
          const parts: string[] = [];
          if (Math.abs(bright - 1) > 0.01) parts.push(`brightness(${bright.toFixed(2)})`);
          if (Math.abs(contrast - 1) > 0.01) parts.push(`contrast(${contrast.toFixed(2)})`);
          if (Math.abs(sat - 1) > 0.01) parts.push(`saturate(${sat.toFixed(2)})`);
          if (sepia > 0.01) parts.push(`sepia(${sepia.toFixed(2)})`);
          if (Math.abs(hue) >= 1) parts.push(`hue-rotate(${hue.toFixed(0)}deg)`);
          return parts.length > 0 ? parts.join(' ') : 'none';
        };

        const colorFilter = buildColorFilter();

        const getSourceDims = (src: CanvasImageSource): { sw: number; sh: number } => {
          const anySrc = src as unknown as {
            videoWidth?: number;
            videoHeight?: number;
            naturalWidth?: number;
            naturalHeight?: number;
            width?: number;
            height?: number;
          };
          const sw = anySrc.videoWidth || anySrc.naturalWidth || anySrc.width || w;
          const sh = anySrc.videoHeight || anySrc.naturalHeight || anySrc.height || h;
          return { sw: Math.max(1, sw), sh: Math.max(1, sh) };
        };

        const drawImageCover = (
          src: CanvasImageSource,
          dx: number,
          dy: number,
          dw: number,
          dh: number
        ) => {
          const { sw, sh } = getSourceDims(src);
          const srcRatio = sw / sh;
          const dstRatio = dw / dh;
          let sx = 0;
          let sy = 0;
          let cropW = sw;
          let cropH = sh;
          if (srcRatio > dstRatio) {
            cropW = sh * dstRatio;
            sx = (sw - cropW) / 2;
          } else {
            cropH = sw / dstRatio;
            sy = (sh - cropH) / 2;
          }
          ctx.drawImage(src, sx, sy, cropW, cropH, dx, dy, dw, dh);
        };

        const drawImageContain = (
          src: CanvasImageSource,
          maxW: number,
          maxH: number
        ) => {
          const { sw, sh } = getSourceDims(src);
          const scale = Math.min(maxW / sw, maxH / sh);
          const dw = sw * scale;
          const dh = sh * scale;
          ctx.drawImage(src, -dw / 2, -dh / 2, dw, dh);
        };

        if (
          layer.collageLayout &&
          layer.collageLayout !== 'single' &&
          layer.collageSources &&
          layer.collageSources.length >= 2
        ) {
          // Multi-Photo Collage Grid rendering (orientation-aware 2-Up, 3-Up Story, 4-Up 2x2)
          const gap = Math.max(4, Math.round(Math.min(w, h) * 0.014));
          const isPortrait = h > w * 1.1;
          const cells: Array<{ x: number; y: number; cw: number; ch: number }> = [];
          if (layer.collageLayout === 'grid-2up') {
            if (isPortrait) {
              const cw = w - gap * 2;
              const ch = (h - gap * 3) / 2;
              cells.push(
                { x: -w / 2 + gap, y: -h / 2 + gap, cw, ch },
                { x: -w / 2 + gap, y: -h / 2 + gap * 2 + ch, cw, ch }
              );
            } else {
              const cw = (w - gap * 3) / 2;
              const ch = h - gap * 2;
              cells.push(
                { x: -w / 2 + gap, y: -h / 2 + gap, cw, ch },
                { x: -w / 2 + gap * 2 + cw, y: -h / 2 + gap, cw, ch }
              );
            }
          } else if (layer.collageLayout === 'grid-3up') {
            if (isPortrait) {
              const topH = (h - gap * 3) * 0.54;
              const botH = h - gap * 3 - topH;
              const halfW = (w - gap * 3) / 2;
              cells.push(
                { x: -w / 2 + gap, y: -h / 2 + gap, cw: w - gap * 2, ch: topH },
                { x: -w / 2 + gap, y: -h / 2 + gap * 2 + topH, cw: halfW, ch: botH },
                { x: -w / 2 + gap * 2 + halfW, y: -h / 2 + gap * 2 + topH, cw: halfW, ch: botH }
              );
            } else {
              const leftW = (w - gap * 3) * 0.56;
              const rightW = w - gap * 3 - leftW;
              const halfH = (h - gap * 3) / 2;
              cells.push(
                { x: -w / 2 + gap, y: -h / 2 + gap, cw: leftW, ch: h - gap * 2 },
                { x: -w / 2 + gap * 2 + leftW, y: -h / 2 + gap, cw: rightW, ch: halfH },
                { x: -w / 2 + gap * 2 + leftW, y: -h / 2 + gap * 2 + halfH, cw: rightW, ch: halfH }
              );
            }
          } else {
            const cw = (w - gap * 3) / 2;
            const ch = (h - gap * 3) / 2;
            cells.push(
              { x: -w / 2 + gap, y: -h / 2 + gap, cw, ch },
              { x: -w / 2 + gap * 2 + cw, y: -h / 2 + gap, cw, ch },
              { x: -w / 2 + gap, y: -h / 2 + gap * 2 + ch, cw, ch },
              { x: -w / 2 + gap * 2 + cw, y: -h / 2 + gap * 2 + ch, cw, ch }
            );
          }

          ctx.fillStyle = '#0b0d12';
          ctx.fillRect(-w / 2, -h / 2, w, h);
          ctx.filter = colorFilter;
          cells.forEach((cell, idx) => {
            const src = layer.collageSources![idx % layer.collageSources!.length] as CanvasImageSource;
            ctx.save();
            ctx.beginPath();
            ctx.roundRect(cell.x, cell.y, cell.cw, cell.ch, 6);
            ctx.clip();
            drawImageCover(src, cell.x, cell.y, cell.cw, cell.ch);
            ctx.restore();
          });
          ctx.filter = 'none';
        } else if (layer.framingMode === 'blur-fill') {
          const src = layer.source as CanvasImageSource;
          ctx.save();
          ctx.filter = `${colorFilter === 'none' ? '' : `${colorFilter} `}blur(16px) brightness(0.58)`.trim();
          drawImageCover(src, -w * 0.56, -h * 0.56, w * 1.12, h * 1.12);
          ctx.restore();

          ctx.save();
          ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
          ctx.shadowBlur = 18;
          ctx.filter = colorFilter;
          drawImageContain(src, w * 0.94, h * 0.94);
          ctx.restore();
          ctx.filter = 'none';
        } else if (layer.framingMode === 'fit-bars') {
          ctx.fillStyle = '#07090d';
          ctx.fillRect(-w / 2, -h / 2, w, h);
          ctx.filter = colorFilter;
          drawImageContain(layer.source as CanvasImageSource, w, h);
          ctx.filter = 'none';
        } else {
          ctx.filter = colorFilter;
          drawImageCover(layer.source as CanvasImageSource, -w / 2, -h / 2, w, h);
          ctx.filter = 'none';
        }

        // Motion blur directional ghost pass
        if ((layer.motionBlur ?? 0) > 0.05) {
          const mb = layer.motionBlur!;
          const offset = w * 0.018 * mb;
          ctx.save();
          ctx.globalAlpha = alpha * Math.min(0.32, mb * 0.28);
          drawImageCover(layer.source as CanvasImageSource, -w / 2 - offset, -h / 2, w, h);
          drawImageCover(layer.source as CanvasImageSource, -w / 2 + offset, -h / 2, w, h);
          ctx.restore();
        }

        // Chromatic RGB split pass (from preset stack OR Glitch_RGB transition)
        const glitchBoost =
          tType === 'Glitch_RGB' ? Math.sin(tProg * Math.PI) * 0.85 : 0;
        const rgbAmt = Math.min(1, (layer.rgbSplit ?? 0) + glitchBoost);
        if (rgbAmt > 0.04) {
          const shift = Math.max(2, w * 0.012 * rgbAmt);
          ctx.save();
          ctx.globalCompositeOperation = 'screen';
          ctx.globalAlpha = alpha * Math.min(0.45, rgbAmt * 0.36);
          ctx.filter = 'hue-rotate(-55deg) saturate(2.2)';
          drawImageCover(layer.source as CanvasImageSource, -w / 2 - shift, -h / 2, w, h);
          ctx.filter = 'hue-rotate(140deg) saturate(2.2)';
          drawImageCover(layer.source as CanvasImageSource, -w / 2 + shift, -h / 2, w, h);
          ctx.filter = 'none';
          ctx.restore();
        }

        if (layer.glow > 0.02 && this.backend === 'canvas2d') {
          ctx.globalCompositeOperation = 'screen';
          ctx.globalAlpha = Math.min(0.45, layer.glow * 0.35) * alpha;
          drawImageCover(layer.source as CanvasImageSource, -w / 2, -h / 2, w, h);
          ctx.globalCompositeOperation = 'source-over';
        }
      }
      ctx.restore();

      // Apply per-clip non-destructive watermark / logo removal right after the video layer
      // so text/caption overlays on upper tracks (V2) remain razor-sharp on top!
      if (!layer.textOverlay && layer.watermarkRemovals && layer.watermarkRemovals.length > 0) {
        this.applyWatermarkRemovalRegions(layer.watermarkRemovals, w, h);
      }
    }
    ctx.restore();

    // 1b. Screen-space Post-FX fallback (runs in Canvas2D/WebGL2; WebGPU executes full-res WGSL 3D LUT + Lift/Gamma/Gain + Mask + Grain + Vignette natively!)
    const activeMask = primaryColorLayer?.mask?.enabled ? primaryColorLayer.mask : undefined;
    if (this.backend !== 'webgpu') {
      // Approximate 3-Way Lift / Gamma / Gain tint wash on Canvas2D/WebGL2 fallback
      if (primaryColorLayer) {
        const lift = primaryColorLayer.lift ?? [0, 0, 0];
        const gain = primaryColorLayer.gain ?? [1, 1, 1];
        const gamma = primaryColorLayer.gamma ?? [1, 1, 1];
        const liftMag = Math.abs(lift[0]) + Math.abs(lift[1]) + Math.abs(lift[2]);
        const gainMag = Math.abs(gain[0] - 1) + Math.abs(gain[1] - 1) + Math.abs(gain[2] - 1);
        const gammaMag = Math.abs(gamma[0] - 1) + Math.abs(gamma[1] - 1) + Math.abs(gamma[2] - 1);
        if (liftMag > 0.01 || gainMag > 0.01 || gammaMag > 0.01) {
          const avgGain = (gain[0] + gain[1] + gain[2]) / 3;
          const rShift = Math.round(Math.max(0, Math.min(255, 128 + (lift[0] + (gain[0] - 1) * 0.6 + (gamma[0] - 1) * 0.4) * 180)));
          const gShift = Math.round(Math.max(0, Math.min(255, 128 + (lift[1] + (gain[1] - 1) * 0.6 + (gamma[1] - 1) * 0.4) * 180)));
          const bShift = Math.round(Math.max(0, Math.min(255, 128 + (lift[2] + (gain[2] - 1) * 0.6 + (gamma[2] - 1) * 0.4) * 180)));
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.globalCompositeOperation = 'soft-light';
          ctx.globalAlpha = Math.min(0.65, (liftMag + gainMag + gammaMag) * 0.45);
          ctx.fillStyle = `rgb(${rShift}, ${gShift}, ${bShift})`;
          ctx.fillRect(0, 0, w, h);
          if (Math.abs(avgGain - 1) > 0.03) {
            ctx.globalCompositeOperation = avgGain > 1 ? 'screen' : 'multiply';
            ctx.globalAlpha = Math.min(0.45, Math.abs(avgGain - 1) * 0.4);
            ctx.fillStyle = avgGain > 1 ? '#ffffff' : '#000000';
            ctx.fillRect(0, 0, w, h);
          }
          ctx.restore();
        }
      }

      if (activePostFxLayer?.activeLut) {
        this.applyCubeLutToOffscreen(
          activePostFxLayer.activeLut.lut,
          activePostFxLayer.activeLut.intensity
        );
      }

      if (activePostFxLayer?.tintOverlay) {
        const tint = activePostFxLayer.tintOverlay;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalCompositeOperation =
          tint.blendMode === 'normal' ? 'source-over' : tint.blendMode;
        ctx.globalAlpha = tint.opacity;
        ctx.fillStyle = tint.hex;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }

      if (activePostFxLayer && (activePostFxLayer.grain ?? 0) > 0.02) {
        const tile = this.ensureGrainTile();
        if (tile) {
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.globalCompositeOperation = 'overlay';
          ctx.globalAlpha = Math.min(0.32, activePostFxLayer.grain! * 0.28);
          const pat = ctx.createPattern(tile, 'repeat');
          if (pat) {
            const ox = (this.frameCounter * 37) % 128;
            const oy = (this.frameCounter * 53) % 128;
            ctx.translate(-ox, -oy);
            ctx.fillStyle = pat;
            ctx.fillRect(ox, oy, w + 128, h + 128);
          }
          ctx.restore();
        }
      }

      if (activePostFxLayer && (activePostFxLayer.vignette ?? 0) > 0.02) {
        const vig = activePostFxLayer.vignette!;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        const grad = ctx.createRadialGradient(
          w / 2,
          h / 2,
          Math.min(w, h) * (0.48 - vig * 0.18),
          w / 2,
          h / 2,
          Math.max(w, h) * 0.72
        );
        grad.addColorStop(0, 'rgba(0,0,0,0)');
        grad.addColorStop(1, `rgba(0,0,0,${Math.min(0.85, vig * 0.78).toFixed(2)})`);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }

      if (activeMask) {
        this.applyCanvas2dMask(activeMask, w, h);
      }
    }

    // 1c. Screen-space Optical Transition Overlays (Dip White, Light Leak, Film Burn, Audio Sweep)
    if (activeTransitionFx) {
      const { type, progress } = activeTransitionFx;
      const peak = Math.sin(progress * Math.PI);
      if (type === 'Dip_To_White') {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(1, peak * 1.15).toFixed(2)})`;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      } else if (type === 'Light_Leak') {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalCompositeOperation = 'screen';
        const lx = w * (0.15 + progress * 0.7);
        const grad = ctx.createRadialGradient(lx, h * 0.35, 10, lx, h * 0.35, w * 0.75);
        grad.addColorStop(0, `rgba(254, 240, 138, ${(peak * 0.85).toFixed(2)})`);
        grad.addColorStop(0.45, `rgba(249, 115, 22, ${(peak * 0.6).toFixed(2)})`);
        grad.addColorStop(0.85, `rgba(190, 18, 60, ${(peak * 0.3).toFixed(2)})`);
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      } else if (type === 'Film_Burn') {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalCompositeOperation = 'screen';
        const grad = ctx.createRadialGradient(w * 0.78, h * 0.5, 8, w * 0.5, h * 0.5, w * 0.85);
        grad.addColorStop(0, `rgba(254, 249, 195, ${(peak * 0.95).toFixed(2)})`);
        grad.addColorStop(0.35, `rgba(239, 68, 68, ${(peak * 0.75).toFixed(2)})`);
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      } else if (type === 'Audio_Sweep') {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalCompositeOperation = 'screen';
        const sx = w * progress;
        const grad = ctx.createLinearGradient(sx - w * 0.18, 0, sx + w * 0.18, 0);
        grad.addColorStop(0, 'rgba(56, 189, 248, 0)');
        grad.addColorStop(0.5, `rgba(56, 189, 248, ${(peak * 0.42).toFixed(2)})`);
        grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }
    }

    // 2. Present via active hardware backend (WebGPU WGSL 3D LUT -> WebGL2 -> Canvas2D)
    const grade = primaryColorLayer || {
      exposure: 0,
      contrast: 1,
      saturation: 1,
      temperature: 0,
      tint: 0,
      glow: 0,
      opacity: 1,
      lift: [0, 0, 0] as [number, number, number],
      gamma: [1, 1, 1] as [number, number, number],
      gain: [1, 1, 1] as [number, number, number],
    };

    if (this.backend === 'webgpu' && this.gpuDevice && this.gpuContext && this.gpuPipeline) {
      try {
        const activeLut = activePostFxLayer?.activeLut ?? null;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const lutTex = this.ensureWebGpuLutTexture(activeLut ? activeLut.lut : null) as any;
        const gpuRes = this.ensureWebGpuFrameResources(w, h, lutTex);
        if (!gpuRes) {
          throw new Error('WebGPU frame resources unavailable');
        }

        this.gpuDevice.queue.copyExternalImageToTexture(
          { source: this.offscreenCompose },
          { texture: gpuRes.tex },
          [w, h]
        );

        const trCode =
          activeTransitionFx?.type === 'Dip_To_Black'
            ? 2
            : activeTransitionFx?.type === 'Dip_To_White'
            ? 3
            : activeTransitionFx?.type === 'Light_Leak'
            ? 5
            : activeTransitionFx?.type === 'Film_Burn'
            ? 6
            : activeTransitionFx?.type === 'Glitch_RGB'
            ? 7
            : 0;

        const uniforms = packFullWgslUniforms({
          exposure: grade.exposure,
          contrast: grade.contrast,
          saturation: grade.saturation,
          temperature: grade.temperature,
          tint: grade.tint ?? 0,
          glow: grade.glow,
          vignette: activePostFxLayer?.vignette ?? 0,
          grain: activePostFxLayer?.grain ?? 0,
          sharpen: activePostFxLayer?.sharpen ?? 0,
          rgbSplit: activePostFxLayer?.rgbSplit ?? 0,
          opacity: 1.0,
          lutIntensity: activeLut ? activeLut.intensity : 0,
          lift: grade.lift ?? [0, 0, 0],
          gamma: grade.gamma ?? [1, 1, 1],
          gain: grade.gain ?? [1, 1, 1],
          width: w,
          height: h,
          frameIndex: this.frameCounter,
          transitionCode: trCode,
          transitionProgress: activeTransitionFx?.progress ?? 0,
          mask: activeMask,
        });
        this.gpuDevice.queue.writeBuffer(this.gpuUniformBuffer, 0, uniforms);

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
        pass.setBindGroup(0, gpuRes.bindGroup);
        pass.draw(6);
        pass.end();
        this.gpuDevice.queue.submit([encoder.finish()]);
        return;
      } catch {
        // Downgrade cleanly if WebGPU device was lost mid-frame
        this.releaseWebGpuResources();
        if (this.canvas && !this.ctx2d) {
          this.ctx2d = this.canvas.getContext('2d', { willReadFrequently: true });
        }
        this.backend = 'canvas2d';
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
      if (!this.scopeCanvas) {
        this.scopeCanvas = document.createElement('canvas');
        this.scopeCanvas.width = sw;
        this.scopeCanvas.height = sh;
        this.scopeCtx = this.scopeCanvas.getContext('2d', { willReadFrequently: true });
      }
      if (!this.scopeCtx) return null;
      this.scopeCtx.drawImage(this.offscreenCompose, 0, 0, sw, sh);
      return this.scopeCtx.getImageData(0, 0, sw, sh).data;
    } catch {
      return null;
    }
  }

  getCompositeCanvas(): HTMLCanvasElement | null {
    return this.offscreenCompose;
  }

  dispose(): void {
    if (this.gl) {
      if (this.glTex) this.gl.deleteTexture(this.glTex);
      if (this.glVbo) this.gl.deleteBuffer(this.glVbo);
      if (this.glVao) this.gl.deleteVertexArray(this.glVao);
      if (this.glProgram) this.gl.deleteProgram(this.glProgram);
    }
    try {
      this.gpuDevice?.destroy?.();
    } catch { /* noop */ }
    this.releaseWebGpuResources();
    this.canvas = null;
    this.ctx2d = null;
    this.gl = null;
    this.glTex = null;
    this.glVbo = null;
    this.glVao = null;
    this.glProgram = null;
    this.offscreenCompose = null;
    this.offscreenCtx = null;
    this.grainTile = null;
    this.lutScratch = null;
    this.lutScratchCtx = null;
    this.maskScratch = null;
    this.maskScratchCtx = null;
    this.scopeCanvas = null;
    this.scopeCtx = null;
  }
}
