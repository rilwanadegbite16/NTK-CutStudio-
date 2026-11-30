/**
 * Web Audio API Engine providing master playback clock sync, per-track
 * GainNode + StereoPannerNode + AnalyserNode routing, and live VU metering.
 */

import { AudioEngine, AudioMeterLevels } from '../core/adapters';
import {
  OtioTimeline,
  computeEffectiveClipParams,
  getTimelineTracks,
  getTrackLayout,
} from '../core/otioSchema';

interface TrackAudioBus {
  eqLow: BiquadFilterNode;
  eqMid: BiquadFilterNode;
  eqHigh: BiquadFilterNode;
  compressor: DynamicsCompressorNode;
  gain: GainNode;
  pan: StereoPannerNode;
  analyser: AnalyserNode;
  volume: number;
  panVal: number;
  muted: boolean;
}

const importedAudioBuffers = new Map<string, AudioBuffer>();

export async function decodeImportedAudioFile(
  mediaId: string,
  arrayBuffer: ArrayBuffer
): Promise<{ durationSec: number; waveformPeaks: number[] } | null> {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    const audioBuf = await ctx.decodeAudioData(arrayBuffer.slice(0));
    importedAudioBuffers.set(mediaId, audioBuf);

    // Compute 160 RMS waveform peaks directly from decoded PCM samples
    const channel = audioBuf.getChannelData(0);
    const buckets = 160;
    const blockSize = Math.max(1, Math.floor(channel.length / buckets));
    const peaks: number[] = [];
    for (let i = 0; i < buckets; i++) {
      let sum = 0;
      const start = i * blockSize;
      const end = Math.min(channel.length, start + blockSize);
      for (let j = start; j < end; j++) {
        sum += channel[j] * channel[j];
      }
      const rms = Math.sqrt(sum / Math.max(1, end - start));
      peaks.push(Number(Math.min(1, rms * 2.6).toFixed(3)));
    }
    await ctx.close();
    return { durationSec: audioBuf.duration, waveformPeaks: peaks };
  } catch {
    return null;
  }
}

export class WebAudioEngine implements AudioEngine {
  public readonly backend = 'webaudio' as const;
  public isPlaying = false;

  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterAnalyser: AnalyserNode | null = null;
  private trackBuses = new Map<string, TrackAudioBus>();
  private activeSources: AudioScheduledSourceNode[] = [];

  private startAudioCtxTime = 0;
  private startWallMs = 0;
  private startTimelineOffsetSec = 0;
  private currentTimelineSec = 0;
  private activeTimeline: OtioTimeline | null = null;
  private masterVolume = 0.92;
  private masterMuted = false;

  async initialize(): Promise<void> {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume().catch(() => {});
      }
      return;
    }
    const AudioCtx =
      typeof window !== 'undefined'
        ? window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : undefined;
    if (!AudioCtx) return;

    try {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterAnalyser = this.ctx.createAnalyser();
      this.masterAnalyser.fftSize = 256;
      this.masterGain.gain.value = this.masterMuted ? 0 : this.masterVolume;
      this.masterGain.connect(this.masterAnalyser);
      this.masterAnalyser.connect(this.ctx.destination);
    } catch {
      this.ctx = null;
    }
  }

  private ensureTrackBus(trackId: string): TrackAudioBus | null {
    if (!this.ctx || !this.masterGain) return null;
    let bus = this.trackBuses.get(trackId);
    if (!bus) {
      const eqLow = this.ctx.createBiquadFilter();
      eqLow.type = 'lowshelf';
      eqLow.frequency.value = 120;
      eqLow.gain.value = 0;

      const eqMid = this.ctx.createBiquadFilter();
      eqMid.type = 'peaking';
      eqMid.frequency.value = 1000;
      eqMid.Q.value = 1.0;
      eqMid.gain.value = 0;

      const eqHigh = this.ctx.createBiquadFilter();
      eqHigh.type = 'highshelf';
      eqHigh.frequency.value = 8000;
      eqHigh.gain.value = 0;

      const compressor = this.ctx.createDynamicsCompressor();
      compressor.threshold.value = -18;
      compressor.knee.value = 12;
      compressor.ratio.value = 2.5;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.15;

      const gain = this.ctx.createGain();
      const pan = this.ctx.createStereoPanner();
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 256;

      eqLow.connect(eqMid);
      eqMid.connect(eqHigh);
      eqHigh.connect(compressor);
      compressor.connect(gain);
      gain.connect(pan);
      pan.connect(analyser);
      analyser.connect(this.masterGain);

      bus = { eqLow, eqMid, eqHigh, compressor, gain, pan, analyser, volume: 1, panVal: 0, muted: false };
      this.trackBuses.set(trackId, bus);
    }
    return bus;
  }

  /**
   * Master playback clock anchored directly to `AudioContext.currentTime`.
   * Falls back to wall clock only if AudioContext is temporarily unavailable/suspended.
   */
  getCurrentTimeSeconds(): number {
    if (!this.isPlaying) return this.currentTimelineSec;
    if (this.ctx && this.ctx.state === 'running') {
      const elapsed = Math.max(0, this.ctx.currentTime - this.startAudioCtxTime);
      this.currentTimelineSec = Math.max(0, this.startTimelineOffsetSec + elapsed);
      return this.currentTimelineSec;
    }
    const wallElapsed = Math.max(0, (performance.now() - this.startWallMs) / 1000);
    this.currentTimelineSec = Math.max(0, this.startTimelineOffsetSec + wallElapsed);
    return this.currentTimelineSec;
  }

  seek(seconds: number): void {
    this.currentTimelineSec = Math.max(0, seconds);
    this.startTimelineOffsetSec = this.currentTimelineSec;
    this.startWallMs = performance.now();
    if (this.ctx) {
      this.startAudioCtxTime = this.ctx.currentTime;
    }
    if (this.isPlaying && this.activeTimeline) {
      this.stopSources();
      this.scheduleTimelineAudio(this.activeTimeline, this.currentTimelineSec);
    }
  }

  play(timeline: OtioTimeline, startSeconds: number): void {
    this.activeTimeline = timeline;
    this.currentTimelineSec = Math.max(0, startSeconds);
    this.startTimelineOffsetSec = this.currentTimelineSec;
    this.startWallMs = performance.now();
    this.isPlaying = true;

    void this.initialize().then(() => {
      if (!this.isPlaying || !this.ctx) return;
      // Preserve any sub-frame progression while AudioContext was resuming
      this.startTimelineOffsetSec = this.currentTimelineSec;
      this.startAudioCtxTime = this.ctx.currentTime;
      this.stopSources();
      this.scheduleTimelineAudio(timeline, this.currentTimelineSec);
    });
  }

  pause(): void {
    if (this.isPlaying) {
      this.currentTimelineSec = this.getCurrentTimeSeconds();
      this.isPlaying = false;
      this.stopSources();
    }
  }

  private stopSources(): void {
    for (const s of this.activeSources) {
      try {
        s.stop();
        s.disconnect();
      } catch {
        // Already stopped
      }
    }
    this.activeSources = [];
  }

  private scheduleTimelineAudio(timeline: OtioTimeline, offsetSec: number): void {
    if (!this.ctx || !this.masterGain) return;
    const fps = timeline.metadata['cutcraft.settings'].fps;
    const tracks = getTimelineTracks(timeline);
    const hasSolo = tracks.some((t) => t.kind === 'Audio' && t.metadata['cutcraft.track'].solo);
    const now = this.ctx.currentTime;

    for (const track of tracks) {
      const hdr = track.metadata['cutcraft.track'];
      const bus = this.ensureTrackBus(track.id);
      if (!bus) continue;
      const effectiveMuted = hdr.muted || (track.kind === 'Audio' && hasSolo && !hdr.solo);
      bus.gain.gain.setTargetAtTime(effectiveMuted ? 0 : hdr.volume, now, 0.015);
      bus.pan.pan.setTargetAtTime(hdr.pan, now, 0.015);

      const layout = getTrackLayout(track, fps);
      for (const entry of layout) {
        if (entry.item.OTIO_SCHEMA !== 'Clip.2' || !entry.item.enabled) continue;
        const startSec = entry.start.value / fps;
        const endSec = entry.end.value / fps;
        if (endSec <= offsetSec) continue;

        const clip = entry.item;
        const decoded = importedAudioBuffers.get(clip.media_reference.id);
        const eff = computeEffectiveClipParams(clip, 0);

        // Apply clip's Pro 3-band EQ & Dynamics Compressor to track DSP bus
        this.setTrackDsp(
          track.id,
          eff.audio.eqLowDb,
          eff.audio.eqMidDb,
          eff.audio.eqHighDb,
          eff.audio.compressorThresholdDb,
          eff.audio.compressorRatio
        );

        if (decoded) {
          const src = this.ctx.createBufferSource();
          src.buffer = decoded;
          src.playbackRate.value = eff.speed;
          const clipGain = this.ctx.createGain();
          clipGain.gain.value = eff.volume;
          src.connect(clipGain);
          clipGain.connect(bus.eqLow);

          const when = now + Math.max(0, startSec - offsetSec);
          const srcOffset =
            clip.source_range.start_time.value / fps + Math.max(0, offsetSec - startSec);
          const duration = Math.max(0.05, endSec - Math.max(offsetSec, startSec));
          try {
            src.start(when, srcOffset, duration);
            this.activeSources.push(src);
          } catch {
            // Skip invalid offset
          }
        }
      }
    }
  }

  setTrackDsp(
    trackId: string,
    eqLowDb: number,
    eqMidDb: number,
    eqHighDb: number,
    compressorThresholdDb: number,
    compressorRatio: number
  ): void {
    const bus = this.ensureTrackBus(trackId);
    if (!bus || !this.ctx) return;
    const now = this.ctx.currentTime;
    bus.eqLow.gain.setTargetAtTime(Math.max(-12, Math.min(12, eqLowDb)), now, 0.02);
    bus.eqMid.gain.setTargetAtTime(Math.max(-12, Math.min(12, eqMidDb)), now, 0.02);
    bus.eqHigh.gain.setTargetAtTime(Math.max(-12, Math.min(12, eqHighDb)), now, 0.02);
    bus.compressor.threshold.setTargetAtTime(
      Math.max(-48, Math.min(0, compressorThresholdDb)),
      now,
      0.02
    );
    bus.compressor.ratio.setTargetAtTime(Math.max(1, Math.min(20, compressorRatio)), now, 0.02);
  }

  setTrackGain(trackId: string, volume: number, pan: number, muted: boolean): void {
    const bus = this.ensureTrackBus(trackId);
    if (!bus || !this.ctx) return;
    bus.volume = volume;
    bus.panVal = pan;
    bus.muted = muted;
    bus.gain.gain.setTargetAtTime(muted ? 0 : volume, this.ctx.currentTime, 0.015);
    bus.pan.pan.setTargetAtTime(pan, this.ctx.currentTime, 0.015);
  }

  setMasterGain(volume: number, muted: boolean): void {
    this.masterVolume = volume;
    this.masterMuted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : volume, this.ctx.currentTime, 0.015);
    }
  }

  private sampleAnalyser(analyser: AnalyserNode | null, fallbackPeak: number): AudioMeterLevels {
    let peak = fallbackPeak;
    if (analyser && this.isPlaying) {
      const data = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteTimeDomainData(data);
      let maxAmp = 0;
      for (let i = 0; i < data.length; i++) {
        const v = Math.abs(data[i] - 128) / 128;
        if (v > maxAmp) maxAmp = v;
      }
      if (maxAmp > 0.01) peak = Math.min(1, maxAmp * 1.6);
    }
    const leftPeak = Math.max(0, Math.min(1, peak));
    const rightPeak = Math.max(0, Math.min(1, peak * 0.94));
    const toDb = (p: number) => (p <= 0.001 ? -60 : Math.max(-60, Math.min(6, 20 * Math.log10(p))));
    return {
      leftPeak,
      rightPeak,
      leftDb: toDb(leftPeak),
      rightDb: toDb(rightPeak),
    };
  }

  /** Compute live stereo meter levels from real AnalyserNode or active clip waveform envelope. */
  getTrackMeters(trackId: string, playheadFrame?: number, timeline?: OtioTimeline): AudioMeterLevels {
    const tl = timeline || this.activeTimeline;
    let fallbackPeak = 0;
    if (tl && playheadFrame !== undefined) {
      const fps = tl.metadata['cutcraft.settings'].fps;
      const track = getTimelineTracks(tl).find((t) => t.id === trackId);
      if (track && !track.metadata['cutcraft.track'].muted) {
        const layout = getTrackLayout(track, fps);
        const active = layout.find(
          (e) =>
            e.item.OTIO_SCHEMA === 'Clip.2' &&
            playheadFrame >= e.start.value &&
            playheadFrame < e.end.value
        );
        if (active && active.item.OTIO_SCHEMA === 'Clip.2') {
          const peaks = active.item.media_reference.waveformPeaks;
          if (peaks && peaks.length > 0) {
            const norm = (playheadFrame - active.start.value) / Math.max(1, active.duration.value);
            const idx = Math.min(peaks.length - 1, Math.max(0, Math.floor(norm * peaks.length)));
            const eff = computeEffectiveClipParams(active.item, playheadFrame - active.start.value);
            const dynamic = this.isPlaying ? 0.85 + 0.15 * Math.sin(playheadFrame * 0.5) : 0.45;
            fallbackPeak =
              peaks[idx] * track.metadata['cutcraft.track'].volume * eff.volume * dynamic;
          }
        }
      }
    }
    const bus = this.trackBuses.get(trackId);
    return this.sampleAnalyser(bus?.analyser || null, fallbackPeak);
  }

  getMasterMeters(playheadFrame?: number, timeline?: OtioTimeline): AudioMeterLevels {
    const tl = timeline || this.activeTimeline;
    let maxTrackPeak = 0;
    if (tl && !tl.metadata['cutcraft.settings'].masterMuted && playheadFrame !== undefined) {
      for (const t of getTimelineTracks(tl)) {
        const m = this.getTrackMeters(t.id, playheadFrame, tl);
        if (m.leftPeak > maxTrackPeak) maxTrackPeak = m.leftPeak;
      }
      maxTrackPeak *= tl.metadata['cutcraft.settings'].masterVolume;
    }
    return this.sampleAnalyser(this.masterAnalyser, maxTrackPeak);
  }

  dispose(): void {
    this.stopSources();
    this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}

export const audioEngine = new WebAudioEngine();
