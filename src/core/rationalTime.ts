/**
 * Exact integer/frame-based RationalTime and TimeRange math.
 * Port-ready 1:1 with Rust `native-antigravity/crates/nle-core/src/rational_time.rs`.
 * Zero floating-point drift on all timeline arithmetic and comparisons.
 */

export interface RationalTime {
  readonly OTIO_SCHEMA?: 'RationalTime.1';
  /** Exact integer tick/frame value in units of 1/rate seconds. */
  readonly value: number;
  /** Frames or ticks per second (e.g., 24, 30, 60, 48000, or rational numerator 30000/1001 scaled). */
  readonly rate: number;
}

export interface TimeRange {
  readonly OTIO_SCHEMA?: 'TimeRange.1';
  readonly start_time: RationalTime;
  readonly duration: RationalTime;
}

/** Greatest common divisor for exact integer rational math. */
export function gcd(a: number, b: number): number {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x === 0 ? 1 : x;
}

/** Least common multiple for exact rate alignment without float drift. */
export function lcm(a: number, b: number): number {
  const ia = Math.abs(Math.trunc(a));
  const ib = Math.abs(Math.trunc(b));
  if (ia === 0 || ib === 0) return 1;
  return Math.trunc((ia / gcd(ia, ib)) * ib);
}

/**
 * Represent a possibly fractional broadcast rate (e.g., 29.97 = 30000/1001)
 * as an exact integer fraction num/den for zero-drift cross-multiplication.
 */
function rateToFraction(rate: number): { num: bigint; den: bigint } {
  if (Number.isInteger(rate) && rate > 0) {
    return { num: BigInt(rate), den: 1n };
  }
  // Common NTSC fractional rates
  if (Math.abs(rate - 23.976) < 0.002 || Math.abs(rate - 24000 / 1001) < 0.0001) {
    return { num: 24000n, den: 1001n };
  }
  if (Math.abs(rate - 29.97) < 0.002 || Math.abs(rate - 30000 / 1001) < 0.0001) {
    return { num: 30000n, den: 1001n };
  }
  if (Math.abs(rate - 59.94) < 0.002 || Math.abs(rate - 60000 / 1001) < 0.0001) {
    return { num: 60000n, den: 1001n };
  }
  const scaled = Math.round(rate * 1000);
  const g = gcd(scaled, 1000);
  return { num: BigInt(scaled / g), den: BigInt(1000 / g) };
}

export function rationalTime(value: number, rate: number): RationalTime {
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error(`RationalTime rate must be positive, received ${rate}`);
  }
  return {
    OTIO_SCHEMA: 'RationalTime.1',
    value: Math.round(value),
    rate,
  };
}

export function zeroTime(rate: number): RationalTime {
  return rationalTime(0, rate);
}

/** Convert RationalTime to a target rate using exact integer rounding (half-away-from-zero). */
export function rescaledTo(t: RationalTime, targetRate: number): RationalTime {
  if (t.rate === targetRate) {
    return rationalTime(t.value, targetRate);
  }
  const srcF = rateToFraction(t.rate);
  const dstF = rateToFraction(targetRate);
  // targetValue = value * (dstNum / dstDen) / (srcNum / srcDen)
  //             = value * dstNum * srcDen / (dstDen * srcNum)
  const val = BigInt(Math.round(t.value));
  const numerator = val * dstF.num * srcF.den;
  const denominator = dstF.den * srcF.num;
  const half = denominator / 2n;
  const rounded =
    numerator >= 0n
      ? (numerator + half) / denominator
      : (numerator - half) / denominator;
  return rationalTime(Number(rounded), targetRate);
}

/** Exact comparison returning -1, 0, or 1 without floating-point inaccuracy. */
export function compareTime(a: RationalTime, b: RationalTime): -1 | 0 | 1 {
  if (a.rate === b.rate) {
    const av = Math.round(a.value);
    const bv = Math.round(b.value);
    return av < bv ? -1 : av > bv ? 1 : 0;
  }
  const fa = rateToFraction(a.rate);
  const fb = rateToFraction(b.rate);
  // Compare a.value / (fa.num/fa.den) vs b.value / (fb.num/fb.den)
  // => a.value * fa.den * fb.num vs b.value * fb.den * fa.num
  const lhs = BigInt(Math.round(a.value)) * fa.den * fb.num;
  const rhs = BigInt(Math.round(b.value)) * fb.den * fa.num;
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
}

export function equalsTime(a: RationalTime, b: RationalTime): boolean {
  return compareTime(a, b) === 0;
}

export function maxTime(a: RationalTime, b: RationalTime): RationalTime {
  return compareTime(a, b) >= 0 ? a : b;
}

export function minTime(a: RationalTime, b: RationalTime): RationalTime {
  return compareTime(a, b) <= 0 ? a : b;
}

/** Add two RationalTimes; result adopts the higher rate (or a's rate when equal). */
export function addTime(a: RationalTime, b: RationalTime): RationalTime {
  if (a.rate === b.rate) {
    return rationalTime(Math.round(a.value) + Math.round(b.value), a.rate);
  }
  const targetRate = a.rate >= b.rate ? a.rate : b.rate;
  const ra = rescaledTo(a, targetRate);
  const rb = rescaledTo(b, targetRate);
  return rationalTime(ra.value + rb.value, targetRate);
}

export function subtractTime(a: RationalTime, b: RationalTime): RationalTime {
  if (a.rate === b.rate) {
    return rationalTime(Math.round(a.value) - Math.round(b.value), a.rate);
  }
  const targetRate = a.rate >= b.rate ? a.rate : b.rate;
  const ra = rescaledTo(a, targetRate);
  const rb = rescaledTo(b, targetRate);
  return rationalTime(ra.value - rb.value, targetRate);
}

export function clampTime(
  t: RationalTime,
  min: RationalTime,
  max: RationalTime
): RationalTime {
  if (compareTime(t, min) < 0) return rescaledTo(min, t.rate);
  if (compareTime(t, max) > 0) return rescaledTo(max, t.rate);
  return t;
}

export function toSeconds(t: RationalTime): number {
  return t.value / t.rate;
}

export function fromSeconds(seconds: number, rate: number): RationalTime {
  return rationalTime(Math.round(seconds * rate), rate);
}

/** Format RationalTime as SMPTE HH:MM:SS:FF or MM:SS:FF timecode. */
export function toTimecode(t: RationalTime, compact = false): string {
  const nominalRate = Math.max(1, Math.round(t.rate));
  const negative = t.value < 0;
  const totalFrames = Math.abs(Math.round(t.value));
  const frames = totalFrames % nominalRate;
  const totalSeconds = Math.floor(totalFrames / nominalRate);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);

  const pad = (n: number) => String(n).padStart(2, '0');
  const sign = negative ? '-' : '';
  if (compact && hours === 0) {
    return `${sign}${pad(minutes)}:${pad(seconds)}:${pad(frames)}`;
  }
  return `${sign}${pad(hours)}:${pad(minutes)}:${pad(seconds)}:${pad(frames)}`;
}

/** Parse HH:MM:SS:FF or MM:SS:FF timecode into RationalTime. */
export function fromTimecode(tc: string, rate: number): RationalTime {
  const trimmed = tc.trim();
  const negative = trimmed.startsWith('-');
  const parts = trimmed.replace(/^-/, '').split(/[:;]/).map((p) => parseInt(p, 10) || 0);
  const nominalRate = Math.max(1, Math.round(rate));
  let h = 0, m = 0, s = 0, f = 0;
  if (parts.length === 4) {
    [h, m, s, f] = parts;
  } else if (parts.length === 3) {
    [m, s, f] = parts;
  } else if (parts.length === 2) {
    [s, f] = parts;
  } else if (parts.length === 1) {
    [f] = parts;
  }
  const totalFrames = ((h * 3600 + m * 60 + s) * nominalRate) + f;
  return rationalTime(negative ? -totalFrames : totalFrames, rate);
}

// ============================================================================
// TimeRange Operations
// ============================================================================

export function timeRange(start: RationalTime, duration: RationalTime): TimeRange {
  const alignedDuration =
    duration.rate === start.rate ? duration : rescaledTo(duration, start.rate);
  return {
    OTIO_SCHEMA: 'TimeRange.1',
    start_time: rationalTime(start.value, start.rate),
    duration: rationalTime(Math.max(0, alignedDuration.value), start.rate),
  };
}

export function rangeFromStartEnd(start: RationalTime, endExclusive: RationalTime): TimeRange {
  const diff = subtractTime(endExclusive, start);
  return timeRange(start, rationalTime(Math.max(0, diff.value), start.rate));
}

export function endTimeExclusive(range: TimeRange): RationalTime {
  return addTime(range.start_time, range.duration);
}

export function endTimeInclusive(range: TimeRange): RationalTime {
  const end = endTimeExclusive(range);
  if (range.duration.value <= 0) return range.start_time;
  return rationalTime(end.value - 1, end.rate);
}

export function rangeContainsTime(range: TimeRange, t: RationalTime): boolean {
  return (
    compareTime(t, range.start_time) >= 0 &&
    compareTime(t, endTimeExclusive(range)) < 0
  );
}

export function rangesOverlap(a: TimeRange, b: TimeRange): boolean {
  const aEnd = endTimeExclusive(a);
  const bEnd = endTimeExclusive(b);
  return (
    compareTime(a.start_time, bEnd) < 0 &&
    compareTime(b.start_time, aEnd) < 0
  );
}

export function rangeIntersection(a: TimeRange, b: TimeRange): TimeRange | null {
  if (!rangesOverlap(a, b)) return null;
  const start = maxTime(a.start_time, b.start_time);
  const end = minTime(endTimeExclusive(a), endTimeExclusive(b));
  return rangeFromStartEnd(start, end);
}

/** Clamp a TimeRange so it lies strictly inside bounds (e.g., MediaReference available_range). */
export function clampRange(range: TimeRange, bounds: TimeRange): TimeRange {
  const rate = range.start_time.rate;
  const bStart = rescaledTo(bounds.start_time, rate);
  const bEnd = rescaledTo(endTimeExclusive(bounds), rate);
  const rStart = clampTime(range.start_time, bStart, bEnd);
  const rEnd = clampTime(endTimeExclusive(range), rStart, bEnd);
  return rangeFromStartEnd(rStart, rEnd);
}

/**
 * Trim a TimeRange by exact frame deltas on the left (inDelta) and right (outDelta).
 * Positive inDelta trims inward from start; negative extends start earlier.
 * Positive outDelta extends duration; negative trims inward from end.
 * Enforces optional bounds and minimum duration of 1 frame.
 */
export function trimRange(
  range: TimeRange,
  inDeltaFrames: number,
  outDeltaFrames: number,
  bounds?: TimeRange,
  minDurationFrames = 1
): TimeRange {
  const rate = range.start_time.rate;
  const currentStart = range.start_time.value;
  const currentEnd = currentStart + range.duration.value;

  let nextStart = currentStart + Math.round(inDeltaFrames);
  let nextEnd = currentEnd + Math.round(outDeltaFrames);

  if (bounds) {
    const bStart = rescaledTo(bounds.start_time, rate).value;
    const bEnd = rescaledTo(endTimeExclusive(bounds), rate).value;
    nextStart = Math.max(bStart, Math.min(nextStart, bEnd - minDurationFrames));
    nextEnd = Math.min(bEnd, Math.max(nextEnd, nextStart + minDurationFrames));
  }

  if (nextEnd - nextStart < minDurationFrames) {
    if (inDeltaFrames !== 0 && outDeltaFrames === 0) {
      nextStart = nextEnd - minDurationFrames;
    } else {
      nextEnd = nextStart + minDurationFrames;
    }
  }

  return timeRange(
    rationalTime(nextStart, rate),
    rationalTime(Math.max(minDurationFrames, nextEnd - nextStart), rate)
  );
}
