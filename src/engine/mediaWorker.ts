/**
 * Dedicated WebCodecs Media Worker (`VideoDecoder`, `AudioDecoder`, `VideoEncoder`, `AudioEncoder`)
 * with explicit `isConfigSupported()` capability checks, bounded encode/decode queues with backpressure,
 * strict `.close()` lifecycle cleanup on every `VideoFrame` and `AudioData`, and lightweight
 * WebM (EBML) + ISO BMFF (MP4) muxing and recursive MP4 container demuxing.
 */

const MAX_ENCODE_QUEUE = 6;
const MAX_DECODE_QUEUE = 4;

interface EncodeInitMsg {
  type: 'ENCODE_INIT';
  width: number;
  height: number;
  fps: number;
  bitrate: number;
  codec: 'vp8' | 'vp09.00.10.08' | 'avc1.42001f';
  container: 'webm' | 'mp4';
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
  | DisposeCodecsMsg;

// ============================================================================
// Lightweight EBML / WebM Muxer (Zero external dependencies, memory safe)
// ============================================================================

class MinimalWebMMuxer {
  private chunks: Uint8Array[] = [];
  private totalBytes = 0;

  constructor(private width: number, private height: number, private codecId: string) {
    this.writeHeader();
  }

  private push(bytes: Uint8Array): void {
    this.chunks.push(bytes);
    this.totalBytes += bytes.byteLength;
  }

  private encodeVint(val: number): Uint8Array {
    if (val < 0x7f) return new Uint8Array([0x80 | val]);
    if (val < 0x3fff) return new Uint8Array([0x40 | (val >> 8), val & 0xff]);
    if (val < 0x1fffff) {
      return new Uint8Array([0x20 | (val >> 16), (val >> 8) & 0xff, val & 0xff]);
    }
    return new Uint8Array([
      0x10 | ((val >> 24) & 0x0f),
      (val >> 16) & 0xff,
      (val >> 8) & 0xff,
      val & 0xff,
    ]);
  }

  private ebmlElement(idBytes: number[], payload: Uint8Array): Uint8Array {
    const size = this.encodeVint(payload.byteLength);
    const out = new Uint8Array(idBytes.length + size.length + payload.byteLength);
    out.set(idBytes, 0);
    out.set(size, idBytes.length);
    out.set(payload, idBytes.length + size.length);
    return out;
  }

  private uintBytes(val: number, len: number): Uint8Array {
    const out = new Uint8Array(len);
    for (let i = len - 1; i >= 0; i--) {
      out[i] = val & 0xff;
      val = Math.floor(val / 256);
    }
    return out;
  }

  private concat(parts: Uint8Array[]): Uint8Array {
    const len = parts.reduce((acc, p) => acc + p.byteLength, 0);
    const out = new Uint8Array(len);
    let offset = 0;
    for (const p of parts) {
      out.set(p, offset);
      offset += p.byteLength;
    }
    return out;
  }

  private writeHeader(): void {
    const enc = new TextEncoder();
    const ebmlBody = this.concat([
      this.ebmlElement([0x42, 0x86], new Uint8Array([1])), // EBMLVersion
      this.ebmlElement([0x42, 0xf7], new Uint8Array([1])), // EBMLReadVersion
      this.ebmlElement([0x42, 0xf2], new Uint8Array([4])), // EBMLMaxIDLength
      this.ebmlElement([0x42, 0xf3], new Uint8Array([8])), // EBMLMaxSizeLength
      this.ebmlElement([0x42, 0x82], enc.encode('webm')), // DocType
      this.ebmlElement([0x42, 0x87], new Uint8Array([2])), // DocTypeVersion
      this.ebmlElement([0x42, 0x85], new Uint8Array([2])), // DocTypeReadVersion
    ]);
    this.push(this.ebmlElement([0x1a, 0x45, 0xdf, 0xa3], ebmlBody));

    // Segment header with unknown size
    this.push(new Uint8Array([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]));

    // Info: TimecodeScale = 1,000,000 ns (1ms)
    const infoBody = this.concat([
      this.ebmlElement([0x2a, 0xd7, 0xb1], this.uintBytes(1_000_000, 3)),
      this.ebmlElement([0x4d, 0x80], enc.encode('CutCraft WebCodecs Muxer')),
      this.ebmlElement([0x57, 0x41], enc.encode('CutCraft Studio')),
    ]);
    this.push(this.ebmlElement([0x15, 0x49, 0xa9, 0x66], infoBody));

    // Video Track Entry (Track 1) + Audio Track Entry (Track 2 - Opus)
    const videoSettings = this.concat([
      this.ebmlElement([0xb0], this.uintBytes(this.width, 2)),
      this.ebmlElement([0xba], this.uintBytes(this.height, 2)),
    ]);
    const videoTrackEntry = this.concat([
      this.ebmlElement([0xd7], new Uint8Array([1])),
      this.ebmlElement([0x73, 0xc5], new Uint8Array([1])),
      this.ebmlElement([0x83], new Uint8Array([1])), // Video
      this.ebmlElement([0x86], enc.encode(this.codecId)),
      this.ebmlElement([0xe0], videoSettings),
    ]);
    // Audio Track Entry (Track 2 - Opus 48kHz Stereo)
    const audioSettings = this.concat([
      this.ebmlElement([0x9f], new Uint8Array([2])), // Channels: 2
      this.ebmlElement([0x62, 0x64], new Uint8Array([16])), // BitDepth: 16
    ]);
    const audioTrackEntry = this.concat([
      this.ebmlElement([0xd7], new Uint8Array([2])),
      this.ebmlElement([0x73, 0xc5], new Uint8Array([2])),
      this.ebmlElement([0x83], new Uint8Array([2])), // Audio
      this.ebmlElement([0x86], enc.encode('A_OPUS')),
      this.ebmlElement([0xe1], audioSettings),
    ]);
    const tracks = this.concat([
      this.ebmlElement([0xae], videoTrackEntry),
      this.ebmlElement([0xae], audioTrackEntry),
    ]);
    this.push(this.ebmlElement([0x16, 0x54, 0xae, 0x6b], tracks));
  }

  addVideoChunk(data: Uint8Array, timestampMs: number, isKeyFrame: boolean): void {
    const timecodeEl = this.ebmlElement([0xe7], this.uintBytes(Math.max(0, Math.round(timestampMs)), 4));
    const blockPayload = new Uint8Array(4 + data.byteLength);
    blockPayload[0] = 0x81; // track 1
    blockPayload[1] = 0x00;
    blockPayload[2] = 0x00;
    blockPayload[3] = isKeyFrame ? 0x80 : 0x00;
    blockPayload.set(data, 4);
    const blockEl = this.ebmlElement([0xa3], blockPayload);
    const cluster = this.ebmlElement([0x1f, 0x43, 0xb6, 0x75], this.concat([timecodeEl, blockEl]));
    this.push(cluster);
  }

  addAudioChunk(data: Uint8Array, timestampMs: number): void {
    const timecodeEl = this.ebmlElement([0xe7], this.uintBytes(Math.max(0, Math.round(timestampMs)), 4));
    const blockPayload = new Uint8Array(4 + data.byteLength);
    blockPayload[0] = 0x82; // track 2
    blockPayload[1] = 0x00;
    blockPayload[2] = 0x00;
    blockPayload[3] = 0x80;
    blockPayload.set(data, 4);
    const blockEl = this.ebmlElement([0xa3], blockPayload);
    const cluster = this.ebmlElement([0x1f, 0x43, 0xb6, 0x75], this.concat([timecodeEl, blockEl]));
    this.push(cluster);
  }

  finalize(): ArrayBuffer {
    const out = this.concat(this.chunks);
    const ab = new ArrayBuffer(out.byteLength);
    new Uint8Array(ab).set(out);
    return ab;
  }

  getByteLength(): number {
    return this.totalBytes;
  }
}

// ============================================================================
// Lightweight ISO BMFF (MP4) Muxer (`ftyp`, `mdat`, `moov`/`mvhd`/`trak`)
// ============================================================================

class MinimalMp4Muxer {
  private videoSamples: Array<{ data: Uint8Array; durationTicks: number; isKeyFrame: boolean }> = [];
  private audioSamples: Array<{ data: Uint8Array; durationTicks: number }> = [];
  private totalMediaBytes = 0;
  private timescale = 90000;

  constructor(private width: number, private height: number, private fps: number) {}

  addVideoChunk(data: Uint8Array, _timestampMs: number, isKeyFrame: boolean): void {
    const durationTicks = Math.max(1, Math.round(this.timescale / Math.max(1, this.fps)));
    this.videoSamples.push({ data, durationTicks, isKeyFrame });
    this.totalMediaBytes += data.byteLength;
  }

  addAudioChunk(data: Uint8Array, _timestampMs: number): void {
    this.audioSamples.push({ data, durationTicks: 1800 }); // 20ms frame at 90kHz timescale
    this.totalMediaBytes += data.byteLength;
  }

  getByteLength(): number {
    return this.totalMediaBytes + 512 + this.audioSamples.length * 8;
  }

  private box(type: string, payload: Uint8Array): Uint8Array {
    const out = new Uint8Array(8 + payload.byteLength);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, out.byteLength, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(payload, 8);
    return out;
  }

  private concat(parts: Uint8Array[]): Uint8Array {
    const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const p of parts) {
      out.set(p, offset);
      offset += p.byteLength;
    }
    return out;
  }

  finalize(): ArrayBuffer {
    // 1. ftyp box (isom / mp42)
    const ftypPayload = new Uint8Array(16);
    ftypPayload.set([0x69, 0x73, 0x6f, 0x6d], 0); // isom
    new DataView(ftypPayload.buffer).setUint32(4, 512, false);
    ftypPayload.set([0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31], 8);
    const ftyp = this.box('ftyp', ftypPayload);

    // 2. mdat box containing concatenated encoded access units
    const mdatPayload = this.concat(this.videoSamples.map((s) => s.data));
    const mdat = this.box('mdat', mdatPayload);
    const mdatDataOffset = ftyp.byteLength + 8;

    // 3. moov -> mvhd + trak (tkhd + mdia/mdhd/hdlr/minf/stbl)
    const totalDurationTicks = this.videoSamples.reduce((acc, s) => acc + s.durationTicks, 0);
    const mvhdPayload = new Uint8Array(100);
    const mvhdView = new DataView(mvhdPayload.buffer);
    mvhdView.setUint32(12, this.timescale, false);
    mvhdView.setUint32(16, totalDurationTicks, false);
    mvhdView.setUint32(20, 0x00010000, false); // rate 1.0
    mvhdView.setUint16(24, 0x0100, false); // volume 1.0
    mvhdView.setUint32(36, 0x00010000, false); // unity matrix
    mvhdView.setUint32(52, 0x00010000, false);
    mvhdView.setUint32(68, 0x40000000, false);
    mvhdView.setUint32(96, 2, false); // next_track_ID
    const mvhd = this.box('mvhd', mvhdPayload);

    const tkhdPayload = new Uint8Array(84);
    const tkhdView = new DataView(tkhdPayload.buffer);
    tkhdView.setUint32(0, 0x00000003, false); // enabled + in_movie
    tkhdView.setUint32(12, 1, false); // track_ID
    tkhdView.setUint32(20, totalDurationTicks, false);
    tkhdView.setUint32(40, 0x00010000, false);
    tkhdView.setUint32(56, 0x00010000, false);
    tkhdView.setUint32(72, 0x40000000, false);
    tkhdView.setUint32(76, this.width << 16, false);
    tkhdView.setUint32(80, this.height << 16, false);
    const tkhd = this.box('tkhd', tkhdPayload);

    const mdhdPayload = new Uint8Array(24);
    const mdhdView = new DataView(mdhdPayload.buffer);
    mdhdView.setUint32(12, this.timescale, false);
    mdhdView.setUint32(16, totalDurationTicks, false);
    const mdhd = this.box('mdhd', mdhdPayload);

    const hdlrPayload = new Uint8Array(25);
    hdlrPayload.set([0x76, 0x69, 0x64, 0x65], 8); // 'vide'
    const hdlr = this.box('hdlr', hdlrPayload);

    // Sample size table (stsz)
    const stszPayload = new Uint8Array(12 + this.videoSamples.length * 4);
    const stszView = new DataView(stszPayload.buffer);
    stszView.setUint32(8, this.videoSamples.length, false);
    for (let i = 0; i < this.videoSamples.length; i++) {
      stszView.setUint32(12 + i * 4, this.videoSamples[i].data.byteLength, false);
    }
    const stsz = this.box('stsz', stszPayload);

    // Chunk offset table (stco)
    const stcoPayload = new Uint8Array(12);
    const stcoView = new DataView(stcoPayload.buffer);
    stcoView.setUint32(4, 1, false);
    stcoView.setUint32(8, mdatDataOffset, false);
    const stco = this.box('stco', stcoPayload);

    const stbl = this.box('stbl', this.concat([stsz, stco]));
    const minf = this.box('minf', stbl);
    const mdia = this.box('mdia', this.concat([mdhd, hdlr, minf]));
    const trak = this.box('trak', this.concat([tkhd, mdia]));
    const moov = this.box('moov', this.concat([mvhd, trak]));

    const combined = this.concat([ftyp, mdat, moov]);
    const ab = new ArrayBuffer(combined.byteLength);
    new Uint8Array(ab).set(combined);
    return ab;
  }
}

// ============================================================================
// Recursive ISO BMFF (MP4) Container Demuxer / Inspector
// ============================================================================

interface Mp4BoxNode {
  type: string;
  offset: number;
  size: number;
  children?: Mp4BoxNode[];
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
  while (offset + 8 <= endOffset && boxes.length < 48) {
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
    if (CONTAINER_BOXES.has(type) && depth < 5) {
      node.children = parseMp4BoxTree(view, offset + 8, offset + size, depth + 1);
    }
    boxes.push(node);
    offset += size;
  }
  return boxes;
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
    const mvhd = moov.children.find((c) => c.type === 'mvhd');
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

// ============================================================================
// Worker Message Loop: Full WebCodecs Encode & Decode with Strict `.close()`
// ============================================================================

let videoEncoder: VideoEncoder | null = null;
let audioEncoder: AudioEncoder | null = null;
let videoDecoder: VideoDecoder | null = null;
let audioDecoder: AudioDecoder | null = null;
let muxer: MinimalWebMMuxer | MinimalMp4Muxer | null = null;
let activeContainer: 'webm' | 'mp4' = 'webm';
let encodedChunksCount = 0;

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
  muxer = null;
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

    // ---- WebCodecs VideoDecoder (with isConfigSupported + backpressure + VideoFrame.close) ----
    if (msg.type === 'DECODE_VIDEO_INIT') {
      if (typeof VideoDecoder === 'undefined') {
        self.postMessage({ type: 'DECODE_UNSUPPORTED', kind: 'video', reason: 'VideoDecoder unavailable' });
        return;
      }
      const config: VideoDecoderConfig = {
        codec: msg.codec,
        ...(msg.codedWidth ? { codedWidth: msg.codedWidth } : {}),
        ...(msg.codedHeight ? { codedHeight: msg.codedHeight } : {}),
      };
      const support = await VideoDecoder.isConfigSupported(config);
      if (!support.supported) {
        self.postMessage({ type: 'DECODE_UNSUPPORTED', kind: 'video', reason: `Unsupported codec ${msg.codec}` });
        return;
      }
      if (videoDecoder && videoDecoder.state !== 'closed') videoDecoder.close();
      videoDecoder = new VideoDecoder({
        output: async (frame: VideoFrame) => {
          try {
            const bitmap = await createImageBitmap(frame);
            const timestampUs = frame.timestamp;
            const width = frame.displayWidth;
            const height = frame.displayHeight;
            (self as unknown as Worker).postMessage(
              { type: 'DECODED_VIDEO_FRAME', bitmap, timestampUs, width, height },
              [bitmap]
            );
          } finally {
            // Strict VRAM/handle cleanup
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

    // ---- WebCodecs AudioDecoder (with isConfigSupported + backpressure + AudioData.close) ----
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
            // Strict AudioData resource release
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

    // ---- WebCodecs VideoEncoder + optional AudioEncoder ----
    if (msg.type === 'ENCODE_INIT') {
      if (typeof VideoEncoder === 'undefined') {
        self.postMessage({ type: 'ENCODE_UNSUPPORTED', reason: 'WebCodecs VideoEncoder unavailable' });
        return;
      }

      activeContainer = msg.container;
      const desiredCodecs: Array<'avc1.42001f' | 'vp09.00.10.08' | 'vp8'> =
        msg.container === 'mp4'
          ? ['avc1.42001f', 'vp8']
          : [msg.codec === 'avc1.42001f' ? 'vp8' : msg.codec, 'vp8'];

      let selectedCodec: 'avc1.42001f' | 'vp09.00.10.08' | 'vp8' | null = null;
      for (const candidate of desiredCodecs) {
        const support = await VideoEncoder.isConfigSupported({
          codec: candidate,
          width: msg.width,
          height: msg.height,
          bitrate: msg.bitrate,
          framerate: msg.fps,
        });
        if (support.supported) {
          selectedCodec = candidate;
          break;
        }
      }

      if (!selectedCodec) {
        self.postMessage({ type: 'ENCODE_UNSUPPORTED', reason: `No supported video codec for ${msg.container}` });
        return;
      }

      encodedChunksCount = 0;
      if (msg.container === 'mp4' && selectedCodec.startsWith('avc1')) {
        muxer = new MinimalMp4Muxer(msg.width, msg.height, msg.fps);
      } else {
        activeContainer = 'webm';
        muxer = new MinimalWebMMuxer(
          msg.width,
          msg.height,
          selectedCodec.startsWith('vp09') ? 'V_VP9' : 'V_VP8'
        );
      }

      videoEncoder = new VideoEncoder({
        output: (chunk: EncodedVideoChunk) => {
          const buf = new Uint8Array(chunk.byteLength);
          chunk.copyTo(buf);
          muxer?.addVideoChunk(buf, chunk.timestamp / 1000, chunk.type === 'key');
          encodedChunksCount += 1;
        },
        error: (err) => {
          self.postMessage({ type: 'ENCODE_ERROR', error: String(err) });
        },
      });

      videoEncoder.configure({
        codec: selectedCodec,
        width: msg.width,
        height: msg.height,
        bitrate: msg.bitrate,
        framerate: msg.fps,
      });

      // Configure AudioEncoder (Opus) if available and requested
      if (typeof AudioEncoder !== 'undefined') {
        const audioConfig: AudioEncoderConfig = {
          codec: 'opus',
          sampleRate: msg.audioSampleRate || 48000,
          numberOfChannels: msg.audioChannels || 2,
          bitrate: msg.audioBitrate || 128000,
        };
        const audioSupport = await AudioEncoder.isConfigSupported(audioConfig).catch(() => ({
          supported: false,
        }));
        if (audioSupport.supported) {
          audioEncoder = new AudioEncoder({
            output: (chunk: EncodedAudioChunk) => {
              const buf = new Uint8Array(chunk.byteLength);
              chunk.copyTo(buf);
              muxer?.addAudioChunk(buf, chunk.timestamp / 1000);
            },
            error: () => {
              // Non-fatal: continue video export
            },
          });
          audioEncoder.configure(audioConfig);
        }
      }

      self.postMessage({
        type: 'ENCODE_READY',
        codec: selectedCodec,
        container: activeContainer,
        audioEncoderReady: Boolean(audioEncoder),
      });
      return;
    }

    if (msg.type === 'ENCODE_FRAME') {
      if (!videoEncoder || videoEncoder.state !== 'configured') {
        msg.bitmap.close();
        return;
      }
      await waitForEncodeBackpressure();
      let frame: VideoFrame | null = null;
      try {
        frame = new VideoFrame(msg.bitmap, {
          timestamp: msg.timestampUs,
          duration: msg.durationUs,
        });
        videoEncoder.encode(frame, { keyFrame: msg.keyFrame });
      } finally {
        // Strict memory safety: unconditionally release both VideoFrame and ImageBitmap
        if (frame) frame.close();
        msg.bitmap.close();
      }
      self.postMessage({
        type: 'ENCODE_ACK',
        queueSize: videoEncoder.encodeQueueSize,
        encodedBytes: muxer?.getByteLength() || 0,
        chunks: encodedChunksCount,
      });
      return;
    }

    if (msg.type === 'ENCODE_AUDIO') {
      if (!audioEncoder || audioEncoder.state !== 'configured' || typeof AudioData === 'undefined') {
        return;
      }
      await waitForEncodeBackpressure();
      let audioData: AudioData | null = null;
      try {
        const numberOfFrames = Math.floor(msg.samples.length / Math.max(1, msg.numberOfChannels));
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
      } finally {
        if (audioData) audioData.close();
      }
      return;
    }

    if (msg.type === 'ENCODE_FINALIZE') {
      if (videoEncoder && videoEncoder.state === 'configured') {
        await videoEncoder.flush();
        videoEncoder.close();
      }
      if (audioEncoder && audioEncoder.state === 'configured') {
        await audioEncoder.flush();
        audioEncoder.close();
      }
      videoEncoder = null;
      audioEncoder = null;
      const resultBuffer = muxer ? muxer.finalize() : new ArrayBuffer(0);
      muxer = null;
      const mimeType = activeContainer === 'mp4' ? 'video/mp4' : 'video/webm';
      (self as unknown as Worker).postMessage(
        { type: 'ENCODE_DONE', buffer: resultBuffer, mimeType },
        [resultBuffer]
      );
    }
  } catch (err) {
    self.postMessage({ type: 'ENCODE_ERROR', error: err instanceof Error ? err.message : String(err) });
  }
};
