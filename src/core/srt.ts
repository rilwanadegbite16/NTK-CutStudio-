/**
 * Pure SubRip (.srt) subtitle serializer and parser backed by exact integer RationalTime.
 * Zero DOM dependencies — portable 1:1 to Rust.
 */

import { TranscriptSegment } from './otioSchema';
import { RationalTime, rationalTime, toSeconds } from './rationalTime';

function pad(n: number, digits = 2): string {
  return String(Math.max(0, Math.floor(n))).padStart(digits, '0');
}

/** Format RationalTime to standard SRT timestamp: HH:MM:SS,mmm */
export function formatSrtTimestamp(rt: RationalTime): string {
  const totalMs = Math.max(0, Math.round(toSeconds(rt) * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const min = Math.floor(totalSec / 60) % 60;
  const hrs = Math.floor(totalSec / 3600);
  return `${pad(hrs)}:${pad(min)}:${pad(sec)},${pad(ms, 3)}`;
}

/** Parse SRT timestamp (HH:MM:SS,mmm or HH:MM:SS.mmm) into exact RationalTime at `fps`. */
export function parseSrtTimestamp(ts: string, fps: number): RationalTime | null {
  const match = ts.trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!match) return null;
  const hrs = Number(match[1]);
  const min = Number(match[2]);
  const sec = Number(match[3]);
  const ms = Number(match[4].padEnd(3, '0'));
  const totalSec = hrs * 3600 + min * 60 + sec + ms / 1000;
  return rationalTime(Math.round(totalSec * fps), fps);
}

/** Serialize timeline transcript/captions into valid UTF-8 .srt subtitle file content. */
export function serializeSRT(segments: TranscriptSegment[]): string {
  const sorted = [...segments].sort((a, b) => a.start.value - b.start.value);
  return sorted
    .map((seg, idx) => {
      const startStr = formatSrtTimestamp(seg.start);
      const endStr = formatSrtTimestamp(seg.end);
      return `${idx + 1}\n${startStr} --> ${endStr}\n${seg.text.trim()}\n`;
    })
    .join('\n');
}

/** Parse a standard .srt file into canonical RationalTime TranscriptSegment entries. */
export function parseSRT(srtText: string, fps: number): TranscriptSegment[] {
  const normalized = srtText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized) return [];

  const blocks = normalized.split(/\n{2,}/);
  const segments: TranscriptSegment[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i].split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;

    // Locate the arrow line (`00:00:01,000 --> 00:00:04,500`)
    const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx < 0) continue;

    const parts = lines[timeLineIdx].split('-->');
    if (parts.length !== 2) continue;

    const start = parseSrtTimestamp(parts[0], fps);
    const end = parseSrtTimestamp(parts[1], fps);
    if (!start || !end) continue;

    const safeEnd = end.value > start.value ? end : rationalTime(start.value + Math.max(15, fps), fps);
    const text = lines.slice(timeLineIdx + 1).join(' ').trim();
    if (!text) continue;

    segments.push({
      id: `srt-${i + 1}-${start.value}`,
      start,
      end: safeEnd,
      text,
      confidence: 1.0,
    });
  }

  return segments;
}
