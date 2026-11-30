/**
 * Pure zero-DOM Adobe `.cube` 3D/1D LUT parser and trilinear color evaluator.
 * Portable 1:1 to Rust (`nle-core` / `wgpu` 3D texture upload).
 */

export interface CubeLutData {
  id: string;
  title: string;
  dimension: '1D' | '3D';
  size: number;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  /** Flattened RGB float values [r0, g0, b0, r1, g1, b1, ...] in 0..1 */
  table: number[];
}

export interface CubeLutParseResult {
  ok: true;
  lut: CubeLutData;
}

export interface CubeLutParseError {
  ok: false;
  error: string;
}

/**
 * Parse an industry-standard `.cube` 3D or 1D LUT text file.
 * Returns structured error messages for invalid/corrupted files without throwing.
 */
export function parseCubeLut(
  rawText: string,
  fallbackTitle = 'Imported LUT'
): CubeLutParseResult | CubeLutParseError {
  if (!rawText || typeof rawText !== 'string') {
    return { ok: false, error: 'LUT file is empty or unreadable.' };
  }

  const lines = rawText.split(/\r?\n/);
  let title = fallbackTitle.replace(/\.cube$/i, '');
  let size3d = 0;
  let size1d = 0;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const table: number[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    if (line.toUpperCase().startsWith('TITLE')) {
      const m = line.match(/^TITLE\s+"?([^"]+)"?/i);
      if (m && m[1].trim()) title = m[1].trim();
      continue;
    }
    if (line.toUpperCase().startsWith('LUT_3D_SIZE')) {
      const val = parseInt(line.split(/\s+/)[1] || '', 10);
      if (!Number.isFinite(val) || val < 2 || val > 65) {
        return {
          ok: false,
          error: `Unsupported LUT_3D_SIZE (${val}). Expected integer between 2 and 65.`,
        };
      }
      size3d = val;
      continue;
    }
    if (line.toUpperCase().startsWith('LUT_1D_SIZE')) {
      const val = parseInt(line.split(/\s+/)[1] || '', 10);
      if (!Number.isFinite(val) || val < 2 || val > 4096) {
        return {
          ok: false,
          error: `Unsupported LUT_1D_SIZE (${val}). Expected integer between 2 and 4096.`,
        };
      }
      size1d = val;
      continue;
    }
    if (line.toUpperCase().startsWith('DOMAIN_MIN')) {
      const parts = line.split(/\s+/).slice(1).map(Number);
      if (parts.length >= 3 && parts.every(Number.isFinite)) {
        domainMin = [parts[0], parts[1], parts[2]];
      }
      continue;
    }
    if (line.toUpperCase().startsWith('DOMAIN_MAX')) {
      const parts = line.split(/\s+/).slice(1).map(Number);
      if (parts.length >= 3 && parts.every(Number.isFinite)) {
        domainMax = [parts[0], parts[1], parts[2]];
      }
      continue;
    }

    // Parse RGB float triplet
    const parts = line.split(/\s+/);
    if (parts.length >= 3) {
      const r = Number(parts[0]);
      const g = Number(parts[1]);
      const b = Number(parts[2]);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        table.push(
          Math.max(0, Math.min(1, r)),
          Math.max(0, Math.min(1, g)),
          Math.max(0, Math.min(1, b))
        );
      }
    }
  }

  if (size3d === 0 && size1d === 0) {
    return {
      ok: false,
      error: 'Missing LUT_3D_SIZE or LUT_1D_SIZE header. Ensure this is a valid .cube LUT file.',
    };
  }

  const dimension: '1D' | '3D' = size3d > 0 ? '3D' : '1D';
  const size = dimension === '3D' ? size3d : size1d;
  const expectedTriplets = dimension === '3D' ? size * size * size : size;
  const actualTriplets = Math.floor(table.length / 3);

  if (actualTriplets < expectedTriplets) {
    return {
      ok: false,
      error: `Incomplete .cube data: expected ${expectedTriplets} RGB entries for ${size}${
        dimension === '3D' ? `^3` : ''
      } LUT, found ${actualTriplets}.`,
    };
  }

  return {
    ok: true,
    lut: {
      id: `lut-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${size}`,
      title,
      dimension,
      size,
      domainMin,
      domainMax,
      table: table.slice(0, expectedTriplets * 3),
    },
  };
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Sample a 1D or 3D `.cube` LUT using exact linear / trilinear interpolation.
 * Safely normalizes log/HDR domains (`domainMin`..`domainMax`) and guards against
 * NaN/Infinity or out-of-range values to prevent clipping artifacts.
 */
export function sampleCubeLut(
  lut: CubeLutData,
  rIn: number,
  gIn: number,
  bIn: number
): [number, number, number] {
  const safeR = Number.isFinite(rIn) ? rIn : 0;
  const safeG = Number.isFinite(gIn) ? gIn : 0;
  const safeB = Number.isFinite(bIn) ? bIn : 0;

  const rNorm = clamp01(
    (safeR - lut.domainMin[0]) / Math.max(1e-6, lut.domainMax[0] - lut.domainMin[0])
  );
  const gNorm = clamp01(
    (safeG - lut.domainMin[1]) / Math.max(1e-6, lut.domainMax[1] - lut.domainMin[1])
  );
  const bNorm = clamp01(
    (safeB - lut.domainMin[2]) / Math.max(1e-6, lut.domainMax[2] - lut.domainMin[2])
  );

  const n = Math.max(2, lut.size);
  const maxIdx = n - 1;

  if (lut.dimension === '1D') {
    const sample1D = (val: number, ch: number) => {
      const f = val * maxIdx;
      const i0 = Math.floor(f);
      const i1 = Math.min(maxIdx, i0 + 1);
      const t = f - i0;
      const v0 = lut.table[i0 * 3 + ch] ?? val;
      const v1 = lut.table[i1 * 3 + ch] ?? val;
      return clamp01(v0 * (1 - t) + v1 * t);
    };
    return [sample1D(rNorm, 0), sample1D(gNorm, 1), sample1D(bNorm, 2)];
  }

  // Standard Adobe .cube 3D layout: R varies fastest, then G, then B
  const rf = rNorm * maxIdx;
  const gf = gNorm * maxIdx;
  const bf = bNorm * maxIdx;

  const r0 = Math.floor(rf);
  const g0 = Math.floor(gf);
  const b0 = Math.floor(bf);
  const r1 = Math.min(maxIdx, r0 + 1);
  const g1 = Math.min(maxIdx, g0 + 1);
  const b1 = Math.min(maxIdx, b0 + 1);

  const dr = rf - r0;
  const dg = gf - g0;
  const db = bf - b0;

  const idx = (ri: number, gi: number, bi: number) => (bi * n * n + gi * n + ri) * 3;
  const c000 = idx(r0, g0, b0);
  const c100 = idx(r1, g0, b0);
  const c010 = idx(r0, g1, b0);
  const c110 = idx(r1, g1, b0);
  const c001 = idx(r0, g0, b1);
  const c101 = idx(r1, g0, b1);
  const c011 = idx(r0, g1, b1);
  const c111 = idx(r1, g1, b1);

  const out: [number, number, number] = [0, 0, 0];
  for (let ch = 0; ch < 3; ch++) {
    const c00 = (lut.table[c000 + ch] ?? 0) * (1 - dr) + (lut.table[c100 + ch] ?? 0) * dr;
    const c10 = (lut.table[c010 + ch] ?? 0) * (1 - dr) + (lut.table[c110 + ch] ?? 0) * dr;
    const c01 = (lut.table[c001 + ch] ?? 0) * (1 - dr) + (lut.table[c101 + ch] ?? 0) * dr;
    const c11 = (lut.table[c011 + ch] ?? 0) * (1 - dr) + (lut.table[c111 + ch] ?? 0) * dr;
    const c0 = c00 * (1 - dg) + c10 * dg;
    const c1 = c01 * (1 - dg) + c11 * dg;
    out[ch] = clamp01(c0 * (1 - db) + c1 * db);
  }
  return out;
}

/**
 * Generate lightweight built-in 9x9x9 3D LUTs offline so users can inspect
 * real 3D LUT color grading immediately without external downloads.
 */
export function buildBuiltIn3dLut(
  style: 'teal-orange' | 'kodak-2383' | 'fuji-eterna' | 'bleach-bypass'
): CubeLutData {
  const size = 9;
  const table: number[] = [];

  for (let bi = 0; bi < size; bi++) {
    const b = bi / (size - 1);
    for (let gi = 0; gi < size; gi++) {
      const g = gi / (size - 1);
      for (let ri = 0; ri < size; ri++) {
        const r = ri / (size - 1);
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        let ro = r;
        let go = g;
        let bo = b;

        if (style === 'teal-orange') {
          // Push shadows toward cool teal, highlights/skin toward warm orange
          const shadowW = Math.pow(1 - luma, 1.5);
          const highW = Math.pow(luma, 1.2);
          ro = clamp01(r - shadowW * 0.09 + highW * 0.11);
          go = clamp01(g + shadowW * 0.03 + highW * 0.02);
          bo = clamp01(b + shadowW * 0.12 - highW * 0.1);
        } else if (style === 'kodak-2383') {
          // S-curve print contrast + subtle warm golden highlights + lifted deep shadows
          const sCurve = (v: number) => clamp01(v + Math.sin((v - 0.5) * Math.PI) * 0.075);
          ro = clamp01(sCurve(r) * 1.04 + 0.012);
          go = clamp01(sCurve(g) * 1.0 + 0.008);
          bo = clamp01(sCurve(b) * 0.93 + 0.018);
        } else if (style === 'fuji-eterna') {
          // Soft cinema highlights, rich emerald-cyan midtones, gentle roll-off
          ro = clamp01(r * 0.95 + 0.02);
          go = clamp01(g * 1.03 + 0.015);
          bo = clamp01(b * 1.02 + 0.022);
        } else if (style === 'bleach-bypass') {
          // Desaturated high-contrast metallic silver retention with smooth sigmoid shoulder/toe roll-off
          // (prevents hard shadow crush / highlight clipping & 8-bit banding)
          const mix = 0.52;
          const cr = r * (1 - mix) + luma * mix;
          const cg = g * (1 - mix) + luma * mix;
          const cb = b * (1 - mix) + luma * mix;
          const softContrast = (v: number) => {
            const x = clamp01(v);
            // Smooth cubic S-curve blended with linear contrast so extremes roll off monotonically
            const s = x * x * (3 - 2 * x);
            return clamp01(x * 0.35 + s * 0.65);
          };
          ro = softContrast(cr);
          go = softContrast(cg);
          bo = clamp01(softContrast(cb) * 1.02);
        }

        table.push(ro, go, bo);
      }
    }
  }

  const titles: Record<typeof style, string> = {
    'teal-orange': 'Cinema Teal & Orange 3D LUT',
    'kodak-2383': 'Kodak 2383 Print Emulation 3D LUT',
    'fuji-eterna': 'Fuji Eterna Soft Cinema 3D LUT',
    'bleach-bypass': 'Silver Bleach Bypass 3D LUT',
  };

  return {
    id: `builtin-lut-${style}`,
    title: titles[style],
    dimension: '3D',
    size,
    domainMin: [0, 0, 0],
    domainMax: [1, 1, 1],
    table,
  };
}
