/**
 * Platform Adapter Interfaces designed for clean 1:1 porting between
 * Browser (WebCodecs / WebGPU / Web Audio / OPFS) and Native Rust
 * (FFmpeg / wgpu / cpal / OS filesystem / CoreML-ONNX-Vulkan) in Antigravity.
 */

import {
  AspectRatioPreset,
  ClipMaskSettings,
  MediaReference,
  OtioTimeline,
  PreviewResolution,
  TranscriptSegment,
} from './otioSchema';
import { RationalTime, TimeRange } from './rationalTime';
import { CubeLutData } from './cubeLut';
import { PresetBlendMode, RichTransitionType } from './presetRegistry';
import type { WatermarkRemovalRegion } from './watermarkRemoval';

export type OpaqueFrameSurface = unknown;
export type OpaqueRenderTarget = unknown;
export type OpaqueBinaryPayload = unknown;

export interface CancelSignal {
  readonly aborted: boolean;
}

export interface DecodedVideoFrameHandle<TSurface = OpaqueFrameSurface> {
  readonly timestampUs: number;
  readonly width: number;
  readonly height: number;
  /** Platform image payload (e.g., VideoFrame / ImageBitmap / HTMLCanvasElement / wgpu Texture handle) */
  readonly payload: TSurface;
  /** Deterministic resource release — MUST be called after compositing to prevent GPU/VRAM leaks. */
  close(): void;
}

export interface DecodedAudioChunkHandle {
  readonly timestampUs: number;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  readonly samples: Float32Array[];
  close(): void;
}

export interface MediaDecoder<TSurface = OpaqueFrameSurface> {
  readonly backend: 'webcodecs-worker' | 'html-media-fallback' | 'synthetic-studio' | 'rust-ffmpeg';
  openMedia(ref: MediaReference, useProxy: boolean): Promise<void>;
  decodeVideoFrame(
    ref: MediaReference,
    sourceTime: RationalTime,
    useProxy: boolean
  ): Promise<DecodedVideoFrameHandle<TSurface> | null>;
  extractWaveformPeaks(ref: MediaReference, buckets: number): Promise<number[]>;
  extractThumbnail(ref: MediaReference, sourceTime: RationalTime, width: number, height: number): Promise<string>;
  dispose(): void;
}

export interface CompositorLayer<TSurface = OpaqueFrameSurface> {
  clipId: string;
  zIndex: number;
  source: TSurface;
  opacity: number;
  positionX: number;
  positionY: number;
  scaleX: number;
  scaleY: number;
  rotationDeg: number;
  exposure: number;
  contrast: number;
  saturation: number;
  temperature: number;
  tint?: number;
  glow: number;
  lift?: [number, number, number];
  gamma?: [number, number, number];
  gain?: [number, number, number];
  mask?: ClipMaskSettings;
  watermarkRemovals?: WatermarkRemovalRegion[];
  localFrame?: number;
  vignette?: number;
  grain?: number;
  sharpen?: number;
  rgbSplit?: number;
  motionBlur?: number;
  tintOverlay?: { hex: string; blendMode: PresetBlendMode; opacity: number } | null;
  activeLut?: { lut: CubeLutData; intensity: number } | null;
  transitionAlpha?: number;
  transitionType?: RichTransitionType;
  transitionProgress?: number; // 0..1 across transition span
  isIncomingTransition?: boolean;
  framingMode?: 'blur-fill' | 'smart-crop' | 'fit-bars';
  collageLayout?: 'single' | 'grid-2up' | 'grid-3up' | 'grid-4up';
  collageSources?: TSurface[];
  textOverlay?: {
    text: string;
    fontSize: number;
    color: string;
    backgroundColor: string;
    positionY: number;
    animation?: 'none' | 'kinetic-pop' | 'slide-up' | 'cinema-fade' | 'karaoke-highlight';
    localFrame?: number;
  };
}

export interface GpuCompositor<
  TRenderTarget = OpaqueRenderTarget,
  TSurface = OpaqueFrameSurface,
> {
  readonly backend: 'webgpu' | 'webgl2' | 'canvas2d' | 'rust-wgpu';
  initialize(target: TRenderTarget): Promise<'webgpu' | 'webgl2' | 'canvas2d' | 'rust-wgpu'>;
  resize(width: number, height: number, resolution: PreviewResolution): void;
  renderFrame(layers: CompositorLayer<TSurface>[], clearColor?: [number, number, number, number]): void;
  readPixelsForScopes(): Uint8ClampedArray | null;
  dispose(): void;
}

export interface AudioMeterLevels {
  leftPeak: number; // 0..1
  rightPeak: number; // 0..1
  leftDb: number; // -60..+6
  rightDb: number;
}

export interface AudioEngine {
  readonly backend: 'webaudio' | 'rust-cpal';
  readonly isPlaying: boolean;
  initialize(): Promise<void>;
  getCurrentTimeSeconds(): number;
  seek(seconds: number): void;
  play(timeline: OtioTimeline, startSeconds: number): void;
  pause(): void;
  setTrackGain(trackId: string, volume: number, pan: number, muted: boolean): void;
  setMasterGain(volume: number, muted: boolean): void;
  getTrackMeters(trackId: string): AudioMeterLevels;
  getMasterMeters(): AudioMeterLevels;
  dispose(): void;
}

export interface ProjectPackageSummary {
  id: string;
  name: string;
  updatedAt: number;
  byteSize: number;
  storageBackend: 'opfs' | 'indexeddb' | 'native-fs';
}

export interface ProjectStorage<TBinary = OpaqueBinaryPayload> {
  readonly backend: 'opfs' | 'indexeddb' | 'native-fs';
  initialize(): Promise<'opfs' | 'indexeddb' | 'native-fs'>;
  saveProject(timeline: OtioTimeline): Promise<void>;
  loadProject(projectId: string): Promise<OtioTimeline | null>;
  listProjects(): Promise<ProjectPackageSummary[]>;
  deleteProject?(projectId: string): Promise<void>;
  saveMediaBlob(key: string, data: TBinary, category: 'media' | 'proxy' | 'thumbnail' | 'waveform'): Promise<void>;
  loadMediaBlob(key: string, category: 'media' | 'proxy' | 'thumbnail' | 'waveform'): Promise<TBinary | null>;
  getQuotaEstimate(): Promise<{ usedBytes: number; quotaBytes: number }>;
}

export interface ExportOptions {
  container: 'mp4' | 'webm';
  videoCodec: 'avc1.42001f' | 'vp09.00.41.08' | 'vp09.00.10.08' | 'vp8';
  width: number;
  height: number;
  fps: number;
  videoBitrateBps: number;
  audioBitrateBps: number;
  /** Always renders full-resolution source media on export even if proxy mode is enabled */
  forceFullResolutionSources: true;
}

export interface ExportResolvedFormat {
  requestedContainer: 'mp4' | 'webm';
  resolvedContainer: 'mp4' | 'webm';
  videoCodecLabel: string;
  audioCodecLabel: string;
  muxerEngine: string;
  fileExtension: 'mp4' | 'webm';
  fallbackOccurred: boolean;
  fallbackReason: string | null;
}

export interface ExportProgress {
  phase: 'preparing' | 'encoding' | 'muxing' | 'completed' | 'cancelled' | 'error';
  currentFrame: number;
  totalFrames: number;
  percent: number;
  encodedBytes: number;
  message: string;
  /** Resolved container/codec details surfaced to the user whenever encoding initializes or falls back */
  resolvedFormat?: ExportResolvedFormat;
}

export interface MediaExporter<
  TBinary = OpaqueBinaryPayload,
  TSignal extends CancelSignal = CancelSignal,
> {
  readonly backend: 'webcodecs-worker' | 'mediarecorder-fallback' | 'rust-ffmpeg';
  exportTimeline(
    timeline: OtioTimeline,
    options: ExportOptions,
    onProgress: (p: ExportProgress) => void,
    signal: TSignal
  ): Promise<TBinary>;
}

export interface SilenceRegion {
  id: string;
  clipId: string;
  trackId: string;
  range: TimeRange;
  avgRmsDb: number;
}

export interface SmartReframeResult {
  aspectRatio: AspectRatioPreset;
  clipOffsets: Array<{ clipId: string; positionX: number; positionY: number; scaleX: number; scaleY: number }>;
}

export interface AiAccelerator {
  readonly backend: 'local-dsp-wasm' | 'webgpu-onnx' | 'rust-native-ml';
  generateCaptions(timeline: OtioTimeline): Promise<TranscriptSegment[]>;
  detectSilences(timeline: OtioTimeline, thresholdDb: number, minDurationSeconds: number): Promise<SilenceRegion[]>;
  computeSmartReframe(timeline: OtioTimeline, targetAspect: AspectRatioPreset): Promise<SmartReframeResult>;
}
