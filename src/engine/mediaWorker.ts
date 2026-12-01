/**
 * Dedicated WebCodecs Media Worker (`VideoDecoder`, `AudioDecoder`, `VideoEncoder`, `AudioEncoder`)
 * powered by standards-compliant `mp4-muxer` (ISO BMFF fastStart MP4) and `webm-muxer` (Matroska/WebM),
 * explicit `isConfigSupported()` capability checks, bounded encode/decode queues with backpressure,
 * strict `.close()` lifecycle cleanup on every `VideoFrame` and `AudioData`, and ISO BMFF sample-table
 * (`avcC`/`stts`/`stsz`/`stco`/`stsc`/`stss`) MP4 demuxing directly into `VideoDecoder`.
 */

import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4Target } from 'mp4-muxer';
import { Muxer as WebMMuxer, ArrayBufferTarget as WebMTarget } from 'webm-muxer';
import {
  AUDIO_CODEC_PROBE_ORDER,
  AudioCodecCandidate,
  CodecSupportMatrix,
  ResolvedExportPlan,
  VIDEO_CODEC_PROBE_ORDER,
  VideoCodecCandidate,
  resolveExportPlan,
} from '../core/codecNegotiation';

const MAX_ENCODE_QUEUE = 4;
const MAX_DECODE_QUEUE = 4;

interface EncodeInitMsg {
  type: 'ENCODE_INIT';
  width: number;
  height: number;
  fps: number;
  bitrate: number;
  codec: VideoCodecCandidate;
  container: 'webm' | 'mp4';
  includeAudio?: boolean;
  audioSampleRate?: number;
  audioChannels?: number;
  audioBitrate?: number;
}

interface EncodeFrameMsg {
  type: 'ENCODE_FRAME';
  bitmap: ImageBitmap;
  timestampUs: number;
  durationUs: number;
  keyFrame: boolean;
}

interface EncodeAudioMsg {
  type: 'ENCODE_AUDIO';
  samples: Float32Array;
  sampleRate: number;
  numberOfChannels: number;
  timestampUs: number;
}

interface EncodeFinalizeMsg {
  type: 'ENCODE_FINALIZE';
}

interface DecodeVideoInitMsg {
  type: 'DECODE_VIDEO_INIT';
  codec: string;
  codedWidth?: number;
  codedHeight?: number;
  description?: ArrayBuffer;
}

interface DecodeVideoChunkMsg {
  type: 'DECODE_VIDEO_CHUNK';
  data: ArrayBuffer;
  timestampUs: number;
  durationUs?: number;
  keyFrame: boolean;
}

interface DecodeAudioInitMsg {
  type: 'DECODE_AUDIO_INIT';
  codec: string;
  sampleRate: number;
  numberOfChannels: number;
}

interface DecodeAudioChunkMsg {
  type: 'DECODE_AUDIO_CHUNK';
  data: ArrayBuffer;
  timestampUs: number;
  durationUs?: number;
  keyFrame: boolean;
}

interface ProbeMp4Msg {
  type: 'PROBE_MP4_BOXES';
  buffer: ArrayBuffer;
}

interface DemuxMp4ToDecoderMsg {
  type: 'DEMUX_MP4_TO_DECODER';
  buffer: ArrayBuffer;
  maxFrames?: number;
}

interface DisposeCodecsMsg {
  type: 'DISPOSE';
}

type WorkerInbound =
  | EncodeInitMsg
  | EncodeFrameMsg
  | EncodeAudioMsg
  | EncodeFinalizeMsg
  | DecodeVideoInitMsg
  | DecodeVideoChunkMsg
  | DecodeAudioInitMsg
  | DecodeAudioChunkMsg
  | ProbeMp4Msg
  | DemuxMp4ToDecoderMsg
  | DisposeCodecsMsg;

// ============================================================================
// Standards-Compliant ISO BMFF (MP4) Box & Sample-Table Demuxer for VideoDecoder
// ============================================================================

interface Mp4BoxNode {
  type: string;
  offset: number;
  size: number;
  children?: Mp4BoxNode[];
}

interface DemuxedMp4Sample {
  offset: number;
  size: number;
  timestampUs: number;
  durationUs: number;
  isKeyFrame: boolean;
}

const CONTAINER_BOXES = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts']);

function parseMp4BoxTree(
  view: DataView,
  startOffset: number,
  endOffset: number,
  depth = 0
): Mp4BoxNode[] {
  const boxes: Mp4BoxNode[] = [];
  let offset = startOffset;
  while (offset + 8 <= endOffset && boxes.length < 64) {
    let size = view.getUint32(offset, false);
    const type = String.fromCharCode(
      view.getUint8(offset + 4),
      view.getUint8(offset + 5),
      view.getUint8(offset + 6),
      view.getUint8(offset + 7)
    );
    if (size === 0) size = endOffset - offset;
    if (size < 8 || offset + size > endOffset) break;

    const node: Mp4BoxNode = { type, offset, size };
    if (CONTAINER_BOXES.has(type) && depth < 6) {
      node.children = parseMp4BoxTree(view, offset + 8, offset + size, depth + 1);
    }
    boxes.push(node);
    offset += size;
  }
  return boxes;
}

function findChildBox(parent: Mp4BoxNode | undefined, type: string): Mp4BoxNode | undefined {
  return parent?.children?.find((c) => c.type === type);
}

function demuxMp4Metadata(buffer: ArrayBuffer): {
  boxes: Mp4BoxNode[];
  timescale: number | null;
  durationSec: number | null;
  trackCount: number;
} {
  const view = new DataView(buffer);
  const boxes = parseMp4BoxTree(view, 0, buffer.byteLength);
  let timescale: number | null = null;
  let durationSec: number | null = null;
  let trackCount = 0;

  const moov = boxes.find((b) => b.type === 'moov');
  if (moov?.children) {
    trackCount = moov.children.filter((c) => c.type === 'trak').length;
    const mvhd = findChildBox(moov, 'mvhd');
    if (mvhd && mvhd.size >= 28) {
      const version = view.getUint8(mvhd.offset + 8);
      if (version === 0) {
        timescale = view.getUint32(mvhd.offset + 20, false);
        const dur = view.getUint32(mvhd.offset + 24, false);
        if (timescale > 0) durationSec = dur / timescale;
      }
    }
  }
  return { boxes, timescale, durationSec, trackCount };
}

/**
 * Extract frame-accurate H.264/AVC sample table (`avcC`, `stts`, `stsz`, `stco`/`co64`,
 * `stsc`, `stss`) from an ISO BMFF MP4 buffer so `VideoDecoder` can scrub accurately.
 */
function demuxMp4VideoTrack(buffer: ArrayBuffer): {
  codec: string;
  description: Uint8Array | null;
  samples: DemuxedMp4Sample[];
  timescale: number;
} | null {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const boxes = parseMp4BoxTree(view, 0, buffer.byteLength);
  const moov = boxes.find((b) => b.type === 'moov');
  if (!moov?.children) return null;

  for (const trak of moov.children.filter((c) => c.type === 'trak')) {
    const mdia = findChildBox(trak, 'mdia');
    const hdlr = findChildBox(mdia, 'hdlr');
    if (!hdlr || hdlr.offset + 20 > buffer.byteLength) continue;
    const handlerType = String.fromCharCode(
      bytes[hdlr.offset + 16],
      bytes[hdlr.offset + 17],
      bytes[hdlr.offset + 18],
      bytes[hdlr.offset + 19]
    );
    if (handlerType !== 'vide') continue;

    let timescale = 90000;
    const mdhd = findChildBox(mdia, 'mdhd');
    if (mdhd && mdhd.size >= 24) {
      const ver = view.getUint8(mdhd.offset + 8);
      timescale = ver === 1 ? view.getUint32(mdhd.offset + 28, false) : view.getUint32(mdhd.offset + 20, false);
      if (timescale <= 0) timescale = 90000;
    }

    const minf = findChildBox(mdia, 'minf');
    const stbl = findChildBox(minf, 'stbl');
    if (!stbl) continue;

    // 1. Parse stsd -> avc1 -> avcC description
    let codec = 'avc1.42001f';
    let description: Uint8Array | null = null;
    const stsd = findChildBox(stbl, 'stsd');
    if (stsd && stsd.size > 24) {
      // Search for 'avcC' sub-box inside stsd payload
      const end = stsd.offset + stsd.size;
      for (let pos = stsd.offset + 16; pos + 8 < end; pos++) {
        if (
          bytes[pos + 4] === 0x61 &&
          bytes[pos + 5] === 0x76 &&
          bytes[pos + 6] === 0x63 &&
          bytes[pos + 7] === 0x43
        ) {
          const avccSize = view.getUint32(pos, false);
          if (avccSize >= 15 && pos + avccSize <= end) {
            description = bytes.slice(pos + 8, pos + avccSize);
            if (description.length >= 4) {
              const hex = (v: number) => v.toString(16).padStart(2, '0');
              codec = `avc1.${hex(description[1])}${hex(description[2])}${hex(description[3])}`;
            }
          }
          break;
        }
      }
    }

    // 2. Sample sizes (stsz)
    const stsz = findChildBox(stbl, 'stsz');
    if (!stsz || stsz.size < 20) continue;
    const uniformSize = view.getUint32(stsz.offset + 12, false);
    const sampleCount = view.getUint32(stsz.offset + 16, false);
    if (sampleCount === 0) continue;
    const sampleSizes: number[] = new Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      sampleSizes[i] =
        uniformSize > 0 ? uniformSize : view.getUint32(stsz.offset + 20 + i * 4, false);
    }

    // 3. Chunk offsets (stco or co64)
    const chunkOffsets: number[] = [];
    const stco = findChildBox(stbl, 'stco');
    const co64 = findChildBox(stbl, 'co64');
    if (stco && stco.size >= 16) {
      const count = view.getUint32(stco.offset + 12, false);
      for (let i = 0; i < count; i++) {
        chunkOffsets.push(view.getUint32(stco.offset + 16 + i * 4, false));
      }
    } else if (co64 && co64.size >= 16) {
      const count = view.getUint32(co64.offset + 12, false);
      for (let i = 0; i < count; i++) {
        const hi = view.getUint32(co64.offset + 16 + i * 8, false);
        const lo = view.getUint32(co64.offset + 20 + i * 8, false);
        chunkOffsets.push(hi * 4294967296 + lo);
      }
    }
    if (chunkOffsets.length === 0) continue;

    // 4. Sample-to-chunk (stsc)
    const stscEntries: Array<{ firstChunk: number; samplesPerChunk: number }> = [];
    const stsc = findChildBox(stbl, 'stsc');
    if (stsc && stsc.size >= 16) {
      const count = view.getUint32(stsc.offset + 12, false);
      for (let i = 0; i < count; i++) {
        stscEntries.push({
          firstChunk: view.getUint32(stsc.offset + 16 + i * 12, false),
          samplesPerChunk: view.getUint32(stsc.offset + 20 + i * 12, false),
        });
      }
    }

    // 5. Decoding time-to-sample (stts)
    const sampleDurations: number[] = [];
    const stts = findChildBox(stbl, 'stts');
    if (stts && stts.size >= 16) {
      const count = view.getUint32(stts.offset + 12, false);
      for (let i = 0; i < count; i++) {
        const sCount = view.getUint32(stts.offset + 16 + i * 8, false);
        const sDelta = view.getUint32(stts.offset + 20 + i * 8, false);
        for (let k = 0; k < sCount && sampleDurations.length < sampleCount; k++) {
          sampleDurations.push(sDelta);
        }
      }
    }

    // 6. Sync/keyframe table (stss)
    const keyFrames = new Set<number>();
    const stss = findChildBox(stbl, 'stss');
    if (stss && stss.size >= 16) {
      const count = view.getUint32(stss.offset + 12, false);
      for (let i = 0; i < count; i++) {
        keyFrames.add(view.getUint32(stss.offset + 16 + i * 4, false) - 1);
      }
    } else {
      for (let i = 0; i < sampleCount; i++) keyFrames.add(i);
    }

    // Expand chunks into exact byte-offset samples
    const samples: DemuxedMp4Sample[] = [];
    let sIdx = 0;
    let dtsTicks = 0;
    for (let cIdx = 0; cIdx < chunkOffsets.length && sIdx < sampleCount; cIdx++) {
      const chunkNum1 = cIdx + 1;
      let spc = 1;
      for (let e = stscEntries.length - 1; e >= 0; e--) {
        if (chunkNum1 >= stscEntries[e].firstChunk) {
          spc = stscEntries[e].samplesPerChunk;
          break;
        }
      }
      let curOffset = chunkOffsets[cIdx];
      for (let j = 0; j < spc && sIdx < sampleCount; j++) {
        const sz = sampleSizes[sIdx];
        const durTicks = sampleDurations[sIdx] || Math.round(timescale / 30);
        if (curOffset + sz <= buffer.byteLength) {
          samples.push({
            offset: curOffset,
            size: sz,
            timestampUs: Math.round((dtsTicks / timescale) * 1_000_000),
            durationUs: Math.round((durTicks / timescale) * 1_000_000),
            isKeyFrame: keyFrames.has(sIdx),
          });
        }
        curOffset += sz;
        dtsTicks += durTicks;
        sIdx++;
      }
    }

    return { codec, description, samples, timescale };
  }
  return null;
}

// ============================================================================
// Worker Message Loop: Standards-Compliant WebCodecs Encode/Decode + Muxing
// ============================================================================

let videoEncoder: VideoEncoder | null = null;
let audioEncoder: AudioEncoder | null = null;
let videoDecoder: VideoDecoder | null = null;
let audioDecoder: AudioDecoder | null = null;

let mp4Muxer: Mp4Muxer<Mp4Target> | null = null;
let mp4Target: Mp4Target | null = null;
let webmMuxer: WebMMuxer<WebMTarget> | null = null;
let webmTarget: WebMTarget | null = null;

let activeContainer: 'webm' | 'mp4' = 'webm';
let activeAudioCodecLabel = 'none';
let encodedChunksCount = 0;
let approxEncodedBytes = 0;

async function waitForEncodeBackpressure(): Promise<void> {
  while (
    (videoEncoder && videoEncoder.encodeQueueSize >= MAX_ENCODE_QUEUE) ||
    (audioEncoder && audioEncoder.encodeQueueSize >= MAX_ENCODE_QUEUE)
  ) {
    await new Promise((r) => setTimeout(r, 8));
  }
}

async function waitForDecodeBackpressure(): Promise<void> {
  while (
    (videoDecoder && videoDecoder.decodeQueueSize >= MAX_DECODE_QUEUE) ||
    (audioDecoder && audioDecoder.decodeQueueSize >= MAX_DECODE_QUEUE)
  ) {
    await new Promise((r) => setTimeout(r, 6));
  }
}

function disposeAllCodecs(): void {
  try {
    if (videoEncoder && videoEncoder.state !== 'closed') videoEncoder.close();
  } catch { /* noop */ }
  try {
    if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close();
  } catch { /* noop */ }
  try {
    if (videoDecoder && videoDecoder.state !== 'closed') videoDecoder.close();
  } catch { /* noop */ }
  try {
    if (audioDecoder && audioDecoder.state !== 'closed') audioDecoder.close();
  } catch { /* noop */ }
  videoEncoder = null;
  audioEncoder = null;
  videoDecoder = null;
  audioDecoder = null;
  mp4Muxer = null;
  mp4Target = null;
  webmMuxer = null;
  webmTarget = null;
}

self.onmessage = async (event: MessageEvent<WorkerInbound>) => {
  const msg = event.data;
  try {
    if (msg.type === 'DISPOSE') {
      disposeAllCodecs();
      self.postMessage({ type: 'DISPOSED' });
      return;
    }

    if (msg.type === 'PROBE_MP4_BOXES') {
      const info = demuxMp4Metadata(msg.buffer);
      self.postMessage({
        type: 'MP4_PROBED',
        boxes: info.boxes,
        timescale: info.timescale,
        durationSec: info.durationSec,
        trackCount: info.trackCount,
        maxDecodeQueue: MAX_DECODE_QUEUE,
      });
      return;
    }

    // ---- Frame-Accurate ISO BMFF MP4 Demux -> WebCodecs VideoDecoder ----
    if (msg.type === 'DEMUX_MP4_TO_DECODER') {
      if (typeof VideoDecoder === 'undefined') {
        self.postMessage({ type: 'DECODE_UNSUPPORTED', kind: 'video', reason: 'VideoDecoder unavailable' });
        return;
      }
      const track = demuxMp4VideoTrack(msg.buffer);
      if (!track || track.samples.length === 0) {
        self.postMessage({ type: 'DECODE_UNSUPPORTED', kind: 'video', reason: 'No decodable AVC/MP4 video track found' });
        return;
      }
      const config: VideoDecoderConfig = {
        codec: track.codec,
        ...(track.description ? { description: track.description } : {}),
      };
      const support = await VideoDecoder.isConfigSupported(config);
      if (!support.supported) {
        self.postMessage({ type: 'DECODE_UNSUPPORTED', kind: 'video', reason: `Unsupported MP4 codec ${track.codec}` });
        return;
      }
      if (videoDecoder && videoDecoder.state !== 'closed') videoDecoder.close();
      videoDecoder = new VideoDecoder({
        output: async (frame: VideoFrame) => {
          let bitmap: ImageBitmap | null = null;
          try {
            bitmap = await createImageBitmap(frame);
            const timestampUs = frame.timestamp;
            const width = frame.displayWidth;
            const height = frame.displayHeight;
            (self as unknown as Worker).postMessage(
              { type: 'DECODED_VIDEO_FRAME', bitmap, timestampUs, width, height },
              [bitmap]
            );
            bitmap = null;
          } finally {
            if (bitmap) bitmap.close();
            frame.close();
          }
        },
        error: (err) => {
          self.postMessage({ type: 'DECODE_ERROR', kind: 'video', error: String(err) });
        },
      });
      videoDecoder.configure(config);
      const limit = Math.min(track.samples.length, msg.maxFrames ?? 30);
      for (let i = 0; i < limit; i++) {
        const s = track.samples[i];
        await waitForDecodeBackpressure();
        const slice = msg.buffer.slice(s.offset, s.offset + s.size);
        videoDecoder.decode(
          new EncodedVideoChunk({
            type: s.isKeyFrame ? 'key' : 'delta',
            timestamp: s.timestampUs,
            duration: s.durationUs,
            data: slice,
          })
        );
      }
      await videoDecoder.flush();
      self.postMessage({ type: 'DEMUX_MP4_DONE', decodedSamples: limit, codec: track.codec });
      return;
    }

    // ---- WebCodecs VideoDecoder ----
    if (msg.type === 'DECODE_VIDEO_INIT') {
      if (typeof VideoDecoder === 'undefined') {
        self.postMessage({ type: 'DECODE_UNSUPPORTED', kind: 'video', reason: 'VideoDecoder unavailable' });
        return;
      }
      const config: VideoDecoderConfig = {
        codec: msg.codec,
        ...(msg.codedWidth ? { codedWidth: msg.codedWidth } : {}),
        ...(msg.codedHeight ? { codedHeight: msg.codedHeight } : {}),
        ...(msg.description ? { description: msg.description } : {}),
      };
      const support = await VideoDecoder.isConfigSupported(config);
      if (!support.supported) {
        self.postMessage({ type: 'DECODE_UNSUPPORTED', kind: 'video', reason: `Unsupported codec ${msg.codec}` });
        return;
      }
      if (videoDecoder && videoDecoder.state !== 'closed') videoDecoder.close();
      videoDecoder = new VideoDecoder({
        output: async (frame: VideoFrame) => {
          let bitmap: ImageBitmap | null = null;
          try {
            bitmap = await createImageBitmap(frame);
            const timestampUs = frame.timestamp;
            const width = frame.displayWidth;
            const height = frame.displayHeight;
            (self as unknown as Worker).postMessage(
              { type: 'DECODED_VIDEO_FRAME', bitmap, timestampUs, width, height },
              [bitmap]
            );
            bitmap = null;
          } finally {
            if (bitmap) bitmap.close();
            frame.close();
          }
        },
        error: (err) => {
          self.postMessage({ type: 'DECODE_ERROR', kind: 'video', error: String(err) });
        },
      });
      videoDecoder.configure(config);
      self.postMessage({ type: 'DECODE_VIDEO_READY', codec: msg.codec });
      return;
    }

    if (msg.type === 'DECODE_VIDEO_CHUNK') {
      if (!videoDecoder || videoDecoder.state !== 'configured') return;
      await waitForDecodeBackpressure();
      const chunk = new EncodedVideoChunk({
        type: msg.keyFrame ? 'key' : 'delta',
        timestamp: msg.timestampUs,
        duration: msg.durationUs,
        data: msg.data,
      });
      videoDecoder.decode(chunk);
      return;
    }

    // ---- WebCodecs AudioDecoder ----
    if (msg.type === 'DECODE_AUDIO_INIT') {
      if (typeof AudioDecoder === 'undefined') {
        self.postMessage({ type: 'DECODE_UNSUPPORTED', kind: 'audio', reason: 'AudioDecoder unavailable' });
        return;
      }
      const config: AudioDecoderConfig = {
        codec: msg.codec,
        sampleRate: msg.sampleRate,
        numberOfChannels: msg.numberOfChannels,
      };
      const support = await AudioDecoder.isConfigSupported(config);
      if (!support.supported) {
        self.postMessage({ type: 'DECODE_UNSUPPORTED', kind: 'audio', reason: `Unsupported audio codec ${msg.codec}` });
        return;
      }
      if (audioDecoder && audioDecoder.state !== 'closed') audioDecoder.close();
      audioDecoder = new AudioDecoder({
        output: (audioData: AudioData) => {
          try {
            const frames = audioData.numberOfFrames;
            const pcm = new Float32Array(frames);
            audioData.copyTo(pcm, { planeIndex: 0, format: 'f32-planar' });
            const ab = new ArrayBuffer(pcm.byteLength);
            new Float32Array(ab).set(pcm);
            (self as unknown as Worker).postMessage(
              {
                type: 'DECODED_AUDIO_CHUNK',
                pcmBuffer: ab,
                sampleRate: audioData.sampleRate,
                numberOfChannels: audioData.numberOfChannels,
                timestampUs: audioData.timestamp,
              },
              [ab]
            );
          } finally {
            audioData.close();
          }
        },
        error: (err) => {
          self.postMessage({ type: 'DECODE_ERROR', kind: 'audio', error: String(err) });
        },
      });
      audioDecoder.configure(config);
      self.postMessage({ type: 'DECODE_AUDIO_READY', codec: msg.codec });
      return;
    }

    if (msg.type === 'DECODE_AUDIO_CHUNK') {
      if (!audioDecoder || audioDecoder.state !== 'configured') return;
      await waitForDecodeBackpressure();
      const chunk = new EncodedAudioChunk({
        type: msg.keyFrame ? 'key' : 'delta',
        timestamp: msg.timestampUs,
        duration: msg.durationUs,
        data: msg.data,
      });
      audioDecoder.decode(chunk);
      return;
    }

    // ---- WebCodecs VideoEncoder + AudioEncoder -> `mp4-muxer` / `webm-muxer` ----
    if (msg.type === 'ENCODE_INIT') {
      disposeAllCodecs();
      if (typeof VideoEncoder === 'undefined') {
        self.postMessage({ type: 'ENCODE_UNSUPPORTED', reason: 'WebCodecs VideoEncoder unavailable' });
        return;
      }

      const audioSampleRate = msg.audioSampleRate || 48000;
      const audioChannels = msg.audioChannels || 2;
      const audioBitrate = msg.audioBitrate || 128000;
      const includeAudio = msg.includeAudio !== false;

      // Probe all candidate video codecs across both containers so MP4 can fall back cleanly
      // to WebM (VP9/VP8 + Opus) on platforms lacking proprietary AAC encoding.
      const uniqueVideoCodecs = Array.from(
        new Set<VideoCodecCandidate>([
          ...VIDEO_CODEC_PROBE_ORDER.mp4,
          ...VIDEO_CODEC_PROBE_ORDER.webm,
        ])
      );
      const videoSupport: Partial<Record<VideoCodecCandidate, boolean>> = {};
      const videoUseRealtime: Partial<Record<VideoCodecCandidate, boolean>> = {};
      for (const candidate of uniqueVideoCodecs) {
        const baseCfg: VideoEncoderConfig = {
          codec: candidate,
          width: msg.width,
          height: msg.height,
          bitrate: msg.bitrate,
          framerate: msg.fps,
        };
        const rtSupport = await VideoEncoder.isConfigSupported({
          ...baseCfg,
          latencyMode: 'realtime',
        }).catch(() => ({ supported: false }));
        if (rtSupport.supported) {
          videoSupport[candidate] = true;
          videoUseRealtime[candidate] = true;
        } else {
          const fallbackSupport = await VideoEncoder.isConfigSupported(baseCfg).catch(() => ({
            supported: false,
          }));
          videoSupport[candidate] = Boolean(fallbackSupport.supported);
          videoUseRealtime[candidate] = false;
        }
      }

      const hasAudioEncoder = typeof AudioEncoder !== 'undefined';
      const audioSupport: Partial<Record<AudioCodecCandidate, boolean>> = {};
      if (hasAudioEncoder) {
        for (const cand of AUDIO_CODEC_PROBE_ORDER) {
          const sup = await AudioEncoder.isConfigSupported({
            codec: cand,
            sampleRate: audioSampleRate,
            numberOfChannels: audioChannels,
            bitrate: audioBitrate,
          }).catch(() => ({ supported: false }));
          audioSupport[cand] = Boolean(sup.supported);
        }
      }

      const supportMatrix: CodecSupportMatrix = {
        video: videoSupport,
        audio: audioSupport,
        hasWebCodecsVideo: true,
        hasWebCodecsAudio: hasAudioEncoder,
      };
      const plan: ResolvedExportPlan | null = resolveExportPlan(
        msg.container,
        supportMatrix,
        includeAudio
      );

      if (!plan || plan.videoCodec === 'mediarecorder') {
        self.postMessage({
          type: 'ENCODE_UNSUPPORTED',
          reason: `No supported WebCodecs encoder configuration for ${msg.container}.`,
        });
        return;
      }

      const selectedCodec = plan.videoCodec;
      const selectedAudioCodec: AudioCodecCandidate | null =
        plan.audioCodec === 'none' ? null : plan.audioCodec;
      const useMp4 = plan.resolvedContainer === 'mp4';
      activeContainer = plan.resolvedContainer;
      activeAudioCodecLabel = plan.audioCodecLabel;

      encodedChunksCount = 0;
      approxEncodedBytes = 0;
      mp4Muxer = null;
      mp4Target = null;
      webmMuxer = null;
      webmTarget = null;

      if (useMp4) {
        mp4Target = new Mp4Target();
        mp4Muxer = new Mp4Muxer({
          target: mp4Target,
          fastStart: 'in-memory',
          firstTimestampBehavior: 'offset',
          video: {
            codec: 'avc',
            width: msg.width,
            height: msg.height,
          },
          ...(selectedAudioCodec
            ? {
                audio: {
                  codec: selectedAudioCodec === 'mp4a.40.2' ? 'aac' : 'opus',
                  numberOfChannels: audioChannels,
                  sampleRate: audioSampleRate,
                },
              }
            : {}),
        });
      } else {
        webmTarget = new WebMTarget();
        webmMuxer = new WebMMuxer({
          target: webmTarget,
          firstTimestampBehavior: 'offset',
          video: {
            codec: selectedCodec.startsWith('vp09') ? 'V_VP9' : 'V_VP8',
            width: msg.width,
            height: msg.height,
          },
          ...(selectedAudioCodec
            ? {
                audio: {
                  codec: 'A_OPUS',
                  numberOfChannels: audioChannels,
                  sampleRate: audioSampleRate,
                },
              }
            : {}),
        });
      }

      videoEncoder = new VideoEncoder({
        output: (chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata) => {
          approxEncodedBytes += chunk.byteLength;
          encodedChunksCount += 1;
          if (mp4Muxer) {
            mp4Muxer.addVideoChunk(chunk, meta);
          } else if (webmMuxer) {
            webmMuxer.addVideoChunk(chunk, meta);
          }
        },
        error: (err) => {
          disposeAllCodecs();
          self.postMessage({ type: 'ENCODE_ERROR', error: String(err) });
        },
      });

      videoEncoder.configure({
        codec: selectedCodec,
        width: msg.width,
        height: msg.height,
        bitrate: msg.bitrate,
        framerate: msg.fps,
        ...(videoUseRealtime[selectedCodec] ? { latencyMode: 'realtime' as const } : {}),
      });

      if (selectedAudioCodec && hasAudioEncoder) {
        try {
          audioEncoder = new AudioEncoder({
            output: (chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) => {
              approxEncodedBytes += chunk.byteLength;
              if (mp4Muxer) {
                mp4Muxer.addAudioChunk(chunk, meta);
              } else if (webmMuxer) {
                webmMuxer.addAudioChunk(chunk, meta);
              }
            },
            error: () => {
              // Non-fatal: release broken audio encoder and allow video export to finish
              try {
                if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close();
              } catch { /* noop */ }
              audioEncoder = null;
            },
          });
          audioEncoder.configure({
            codec: selectedAudioCodec,
            sampleRate: audioSampleRate,
            numberOfChannels: audioChannels,
            bitrate: audioBitrate,
          });
        } catch {
          audioEncoder = null;
        }
      }

      self.postMessage({
        type: 'ENCODE_READY',
        codec: selectedCodec,
        container: activeContainer,
        audioEncoderReady: Boolean(audioEncoder),
        audioCodecLabel: activeAudioCodecLabel,
        muxerEngine: plan.muxerEngine,
        resolvedPlan: plan,
      });
      return;
    }

    if (msg.type === 'ENCODE_FRAME') {
      let frame: VideoFrame | null = null;
      try {
        if (!videoEncoder || videoEncoder.state !== 'configured') {
          self.postMessage({
            type: 'ENCODE_ERROR',
            error: 'VideoEncoder is not configured or was closed.',
          });
          return;
        }
        await waitForEncodeBackpressure();
        if (!videoEncoder || videoEncoder.state !== 'configured') {
          self.postMessage({
            type: 'ENCODE_ERROR',
            error: 'VideoEncoder closed during backpressure wait.',
          });
          return;
        }
        frame = new VideoFrame(msg.bitmap, {
          timestamp: msg.timestampUs,
          duration: msg.durationUs,
        });
        videoEncoder.encode(frame, { keyFrame: msg.keyFrame });
        self.postMessage({
          type: 'ENCODE_ACK',
          queueSize: videoEncoder.encodeQueueSize,
          encodedBytes: approxEncodedBytes,
          chunks: encodedChunksCount,
        });
      } finally {
        if (frame) frame.close();
        try {
          msg.bitmap.close();
        } catch { /* noop */ }
      }
      return;
    }

    if (msg.type === 'ENCODE_AUDIO') {
      let audioData: AudioData | null = null;
      try {
        if (audioEncoder && audioEncoder.state === 'configured' && typeof AudioData !== 'undefined') {
          await waitForEncodeBackpressure();
          if (audioEncoder && audioEncoder.state === 'configured') {
            const numberOfFrames = Math.floor(msg.samples.length / Math.max(1, msg.numberOfChannels));
            if (numberOfFrames > 0) {
              const pcmCopy = new Float32Array(msg.samples.length);
              pcmCopy.set(msg.samples);
              audioData = new AudioData({
                format: 'f32',
                sampleRate: msg.sampleRate,
                numberOfFrames,
                numberOfChannels: msg.numberOfChannels,
                timestamp: msg.timestampUs,
                data: pcmCopy,
              });
              audioEncoder.encode(audioData);
            }
          }
        }
        self.postMessage({
          type: 'ENCODE_AUDIO_ACK',
          queueSize: audioEncoder ? audioEncoder.encodeQueueSize : 0,
        });
      } finally {
        if (audioData) audioData.close();
      }
      return;
    }

    if (msg.type === 'ENCODE_FINALIZE') {
      try {
        if (videoEncoder && videoEncoder.state === 'configured') {
          await videoEncoder.flush();
          videoEncoder.close();
        }
        if (audioEncoder && audioEncoder.state === 'configured') {
          await audioEncoder.flush();
          audioEncoder.close();
        }

        let resultBuffer = new ArrayBuffer(0);
        if (mp4Muxer && mp4Target) {
          mp4Muxer.finalize();
          resultBuffer = mp4Target.buffer;
        } else if (webmMuxer && webmTarget) {
          webmMuxer.finalize();
          resultBuffer = webmTarget.buffer;
        }

        const mimeType = activeContainer === 'mp4' ? 'video/mp4' : 'video/webm';
        (self as unknown as Worker).postMessage(
          { type: 'ENCODE_DONE', buffer: resultBuffer, mimeType },
          [resultBuffer]
        );
      } finally {
        disposeAllCodecs();
      }
    }
  } catch (err) {
    disposeAllCodecs();
    self.postMessage({ type: 'ENCODE_ERROR', error: err instanceof Error ? err.message : String(err) });
  }
};
