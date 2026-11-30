/**
 * SubRip (.srt) & WebVTT (.vtt) Subtitle Serializer & Parser.
 * Pure zero-DOM kernel module using exact RationalTime conversion.
 */

import { TranscriptSegment } from './otioSchema';
import { rationalTime, toSeconds } from './rationalTime';

function pad(n: number, len = 2): string {
  return String(Math.floor(n)).padStart(len, '0');
}

function formatSubtitleTimestamp(seconds: number, decimalSep: ',' | '.'): string {
  const safe = Math.max(0, seconds);
  const totalMs = Math.round(safe * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return `${pad(h)}:${pad(m)}:${pad(s)}${decimalSep}${pad(ms, 3)}`;
}

function parseTimestampToSeconds(ts: string): number {
  const cleaned = ts.trim().replace(',', '.');
  const parts = cleaned.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]) || 0;
    const m = Number(parts[1]) || 0;
    const s = Number(parts[2]) || 0;
    return h * 3600 + m * 60 + s;
  }
  if (parts.length === 2) {
    // WebVTT supports MM:SS.mmm shorthand
    const m = Number(parts[0]) || 0;
    const s = Number(parts[1]) || 0;
    return m * 60 + s;
  }
  return 0;
}

/** Serialize timeline transcript segments into standard `.srt` text. */
export function serializeSRT(segments: TranscriptSegment[]): string {
  const sorted = [...segments].sort((a, b) => toSeconds(a.start) - toSeconds(b.start));
  return sorted
    .map((seg, idx) => {
      const start = formatSubtitleTimestamp(toSeconds(seg.start), ',');
      const end = formatSubtitleTimestamp(Math.max(toSeconds(seg.start) + 0.1, toSeconds(seg.end)), ',');
      const body = seg.text.trim();
      return `${idx + 1}\n${start} --> ${end}\n${body}`;
    })
    .join('\n\n')
    .concat(sorted.length > 0 ? '\n' : '');
}

/** Serialize timeline transcript segments into standard WebVTT (`.vtt`) text. */
export function serializeVTT(segments: TranscriptSegment[]): string {
  const sorted = [...segments].sort((a, b) => toSeconds(a.start) - toSeconds(b.start));
  const header = 'WEBVTT\n\n';
  if (sorted.length === 0) return header;
  const body = sorted
    .map((seg, idx) => {
      const start = formatSubtitleTimestamp(toSeconds(seg.start), '.');
      const end = formatSubtitleTimestamp(Math.max(toSeconds(seg.start) + 0.1, toSeconds(seg.end)), '.');
      const speakerPrefix = seg.speaker ? `<v ${seg.speaker}>` : '';
      return `${idx + 1}\n${start} --> ${end}\n${speakerPrefix}${seg.text.trim()}`;
    })
    .join('\n\n');
  return `${header}${body}\n`;
}

/** Parse standard `.srt` file text into RationalTime-aligned TranscriptSegments. */
export function parseSRT(srtText: string, fps: number): TranscriptSegment[] {
  const normalized = srtText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized) return [];

  const blocks = normalized.split(/\n{2,}/);
  const segments: TranscriptSegment[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i].split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;

    const timingIdx = lines.findIndex((l) => l.includes('-->'));
    if (timingIdx < 0) continue;

    const [rawStart, rawEnd] = lines[timingIdx].split('-->').map((s) => s.trim().split(/\s+/)[0]);
    const startSec = parseTimestampToSeconds(rawStart);
    const endSec = Math.max(startSec + 0.2, parseTimestampToSeconds(rawEnd));
    const text = lines.slice(timingIdx + 1).join(' ').trim();
    if (!text) continue;

    const startFrame = Math.max(0, Math.round(startSec * fps));
    const endFrame = Math.max(startFrame + 1, Math.round(endSec * fps));

    segments.push({
      id: `srt-seg-${i + 1}-${startFrame}`,
      start: rationalTime(startFrame, fps),
      end: rationalTime(endFrame, fps),
      text,
      confidence: 1,
    });
  }

  return segments;
}

/** Parse standard WebVTT (`.vtt`) text into RationalTime-aligned TranscriptSegments. */
export function parseVTT(vttText: string, fps: number): TranscriptSegment[] {
  const normalized = vttText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized) return [];

  // Strip leading WEBVTT header and optional NOTE/STYLE blocks
  const blocks = normalized.split(/\n{2,}/);
  const segments: TranscriptSegment[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i].trim();
    if (!block || /^WEBVTT\b/i.test(block) || /^NOTE\b/i.test(block) || /^STYLE\b/i.test(block)) {
      continue;
    }
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const timingIdx = lines.findIndex((l) => l.includes('-->'));
    if (timingIdx < 0) continue;

    const [rawStart, rawEndPart] = lines[timingIdx].split('-->').map((s) => s.trim());
    const rawEnd = rawEndPart.split(/\s+/)[0]; // drop cue settings like align:center line:85%
    const startSec = parseTimestampToSeconds(rawStart);
    const endSec = Math.max(startSec + 0.2, parseTimestampToSeconds(rawEnd));

    let rawText = lines.slice(timingIdx + 1).join(' ').trim();
    let speaker: string | undefined;
    const voiceMatch = rawText.match(/^<v\s+([^>]+)>(.*)$/i);
    if (voiceMatch) {
      speaker = voiceMatch[1].trim();
      rawText = voiceMatch[2].replace(/<\/v>/gi, '').trim();
    }
    // Strip basic VTT inline styling tags (<b>, <i>, <c.color>)
    const text = rawText.replace(/<\/?[a-zA-Z][^>]*>/g, '').trim();
    if (!text) continue;

    const startFrame = Math.max(0, Math.round(startSec * fps));
    const endFrame = Math.max(startFrame + 1, Math.round(endSec * fps));

    segments.push({
      id: `vtt-seg-${segments.length + 1}-${startFrame}`,
      start: rationalTime(startFrame, fps),
      end: rationalTime(endFrame, fps),
      text,
      ...(speaker ? { speaker } : {}),
      confidence: 1,
    });
  }

  return segments;
}

/** Auto-detect and parse either WebVTT (.vtt) or SubRip (.srt) subtitles. */
export function parseSubtitles(text: string, fps: number): TranscriptSegment[] {
  const trimmed = text.replace(/^\uFEFF/, '').trimStart();
  if (/^WEBVTT\b/i.test(trimmed)) {
    return parseVTT(text, fps);
  }
  return parseSRT(text, fps);
}
