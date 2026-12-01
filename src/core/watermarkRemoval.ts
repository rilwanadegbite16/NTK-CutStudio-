/**
 * Pure zero-DOM Watermark / Logo Removal region definitions & helpers.
 * Portable 1:1 to Rust / Antigravity (`nle-core` + `wgpu` inpaint pass).
 */

export type WatermarkRemovalMode = 'inpaint' | 'blur' | 'clone';

export type WatermarkCornerPreset =
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'
  | 'center';

export interface WatermarkRemovalRegion {
  id: string;
  enabled: boolean;
  label: string;
  /** Normalized top-left X coordinate in [0..1] */
  x: number;
  /** Normalized top-left Y coordinate in [0..1] */
  y: number;
  /** Normalized box width in [0.03..0.8] */
  width: number;
  /** Normalized box height in [0.03..0.8] */
  height: number;
  /** Removal algorithm: edge-interpolated inpaint, frosted blur, or adjacent patch clone */
  mode: WatermarkRemovalMode;
  /** Soft edge blending factor [0..1] */
  feather: number;
  /** Effect opacity / strength [0.1..1] */
  strength: number;
}

export const WATERMARK_CORNER_PRESETS: Array<{
  id: WatermarkCornerPreset;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}> = [
  { id: 'top-left', label: 'Top-Left', x: 0.03, y: 0.04, width: 0.22, height: 0.11 },
  { id: 'top-right', label: 'Top-Right', x: 0.75, y: 0.04, width: 0.22, height: 0.11 },
  { id: 'bottom-left', label: 'Bottom-Left', x: 0.03, y: 0.84, width: 0.24, height: 0.12 },
  { id: 'bottom-right', label: 'Bottom-Right', x: 0.73, y: 0.84, width: 0.24, height: 0.12 },
  { id: 'center', label: 'Center Logo', x: 0.36, y: 0.42, width: 0.28, height: 0.16 },
];

export function clampWatermarkRegion(region: WatermarkRemovalRegion): WatermarkRemovalRegion {
  const width = Number(Math.max(0.03, Math.min(0.85, Number.isFinite(region.width) ? region.width : 0.22)).toFixed(4));
  const height = Number(Math.max(0.03, Math.min(0.85, Number.isFinite(region.height) ? region.height : 0.12)).toFixed(4));
  const x = Number(Math.max(0, Math.min(1 - width, Number.isFinite(region.x) ? region.x : 0.74)).toFixed(4));
  const y = Number(Math.max(0, Math.min(1 - height, Number.isFinite(region.y) ? region.y : 0.84)).toFixed(4));
  const feather = Number(Math.max(0, Math.min(1, Number.isFinite(region.feather) ? region.feather : 0.35)).toFixed(3));
  const strength = Number(Math.max(0.1, Math.min(1, Number.isFinite(region.strength) ? region.strength : 1)).toFixed(3));
  return {
    ...region,
    x,
    y,
    width,
    height,
    feather,
    strength,
  };
}

export function createWatermarkRegion(
  preset: WatermarkCornerPreset = 'bottom-right',
  id = `wm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
  overrides?: Partial<WatermarkRemovalRegion>
): WatermarkRemovalRegion {
  const p = WATERMARK_CORNER_PRESETS.find((item) => item.id === preset) || WATERMARK_CORNER_PRESETS[3];
  return clampWatermarkRegion({
    id,
    enabled: true,
    label: `Watermark (${p.label})`,
    x: p.x,
    y: p.y,
    width: p.width,
    height: p.height,
    mode: 'inpaint',
    feather: 0.35,
    strength: 1,
    ...overrides,
  });
}
