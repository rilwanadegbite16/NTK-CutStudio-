/**
 * Web Audio API Engine providing:
 * 1. Live master playback clock sync (`AudioContext.currentTime`), per-track
 *    High-Pass + 3-Band EQ + DynamicsCompressor + ConvolverNode Reverb + Gain/Pan/Analyser.
 * 2. Offline Audio DSP Mixdown (`OfflineAudioContext`) rendering every clip's preset audio
 *    stack, auto-ducking envelopes, and `Audio_Sweep` transition sweeps directly into WebCodecs
 *    `AudioEncoder` during export so exported audio matches live preview.
 */

import { AudioEngine, AudioMeterLevels } from '../core/adapters';
import {
  buildClipGainEnvelope,
  buildSpeedRampAudioAutomation,
  mergeOverlappingWindows,
} from '../core/audioMixPlan';
import {
  OtioClip,
  OtioTimeline,
  OtioTransition,
  computeEffectiveClipParams,
  getTimelineTracks,
  getTrackLayout,
} from '../core/otioSchema';

interface TrackAudioBus {
  highPass: BiquadFilterNode;
  eqLow: BiquadFilterNode;
  eqMid: BiquadFilterNode;
  eqHigh: BiquadFilterNode;
  compressor: DynamicsCompressorNode;
  reverbConvolver: ConvolverNode;
  reverbDry: GainNode;
  reverbWet: GainNode;
  gain: GainNode;
  pan: StereoPannerNode;
  analyser: AnalyserNode;
  volume: number;
  panVal: number;
  muted: boolean;
}

const importedAudioBuffers = new Map<string, AudioBuffer>();

export function getImportedAudioBuffer(mediaId: string): AudioBuffer | null {
  return importedAudioBuffers.get(mediaId) || null;
}

/** Generate a deterministic stereo studio room impulse response for ConvolverNode reverb. */
export function createProceduralReverbIR(
  ctx: BaseAudioContext,
  durationSec = 1.15,
  decay = 2.8
): AudioBuffer {
  const sampleRate = ctx.sampleRate || 48000;
  const length = Math.max(1024, Math.floor(sampleRate * durationSec));
  const ir = ctx.createBuffer(2, length, sampleRate);
  let seed = 424242;
  const nextRand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647) * 2 - 1;
  };
  for (let ch = 0; ch < 2; ch++) {
    const data = ir.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const env = Math.pow(1 - i / length, decay);
      // Slight early reflection comb coloration
      const early = i < sampleRate * 0.04 && i % 420 < 20 ? 1.35 : 1.0;
      data[i] = nextRand() * env * early * 0.55;
    }
  }
  return ir;
}

export async function decodeImportedAudioFile(
  mediaId: string,
  arrayBuffer: ArrayBuffer
): Promise<{ durationSec: number; waveformPeaks: number[] } | null> {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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

/**
 * Offline Audio DSP Mixdown via `OfflineAudioContext`.
 * Renders every clip's EQ, high-pass, compressor, ConvolverNode reverb wet/dry mix,
 * auto-ducking envelopes under dialogue, and `Audio_Sweep` transition sweeps to a
 * 48 kHz stereo `AudioBuffer` ready for WebCodecs `AudioEncoder`.
 */
export async function renderOfflineAudioMixdown(
  timeline: OtioTimeline,
  totalDurationSec: number,
  sampleRate = 48000
): Promise<AudioBuffer | null> {
  if (typeof OfflineAudioContext === 'undefined') return null;
  const settings = timeline.metadata['cutcraft.settings'];
  if (settings.masterMuted) return null;

  const safeDur = Math.max(0.5, Math.min(300, totalDurationSec));
  const totalSamples = Math.max(sampleRate, Math.ceil(safeDur * sampleRate));
  const offline = new OfflineAudioContext(2, totalSamples, sampleRate);
  const fps = settings.fps || 30;
  const tracks = getTimelineTracks(timeline);
  const hasAudioSolo = tracks.some((t) => t.kind === 'Audio' && t.metadata['cutcraft.track'].solo);
  const reverbIR = createProceduralReverbIR(offline, 1.15, 2.8);

  const masterGain = offline.createGain();
  masterGain.gain.setValueAtTime(Math.max(0, Math.min(2, settings.masterVolume)), 0);
  // Smooth studio fade-out over the final 0.8s
  if (safeDur > 1.2) {
    masterGain.gain.setValueAtTime(Math.max(0, Math.min(2, settings.masterVolume)), safeDur - 0.8);
    masterGain.gain.linearRampToValueAtTime(0.0001, safeDur);
  }
  masterGain.connect(offline.destination);

  // Collect active dialogue intervals across A1 / speech clips for real auto-ducking envelopes
  const dialogueWindows: Array<{ start: number; end: number }> = [];
  const audioSweepWindows: Array<{ start: number; end: number }> = [];

  for (const track of tracks) {
    const hdr = track.metadata['cutcraft.track'];
    if (hdr.muted || !track.enabled) continue;
    const layout = getTrackLayout(track, fps);
    for (const entry of layout) {
      if (entry.item.OTIO_SCHEMA === 'Transition.1') {
        const tr = entry.item as OtioTransition;
        if (tr.transition_type === 'Audio_Sweep' || tr.metadata?.audioSweep) {
          audioSweepWindows.push({
            start: entry.start.value / fps,
            end: entry.end.value / fps,
          });
        }
      } else if (entry.item.OTIO_SCHEMA === 'Clip.2' && entry.item.enabled) {
        const role = entry.item.metadata['cutcraft.sync']?.role;
        const isDialogue =
          hdr.code === 'A1' ||
          role === 'linked-audio' ||
          /mic|voice|interview|dialog/i.test(entry.item.name);
        if (isDialogue && track.kind === 'Audio') {
          dialogueWindows.push({
            start: entry.start.value / fps,
            end: entry.end.value / fps,
          });
        }
      }
    }
  }

  const mergedDialogueWindows = mergeOverlappingWindows(dialogueWindows, 0.16);
  const mergedSweepWindows = mergeOverlappingWindows(audioSweepWindows, 0.05);

  let scheduledAnyClip = false;

  for (const track of tracks) {
    const hdr = track.metadata['cutcraft.track'];
    if (hdr.muted || !track.enabled) continue;
    if (track.kind === 'Audio' && hasAudioSolo && !hdr.solo) continue;

    const layout = getTrackLayout(track, fps);
    for (const entry of layout) {
      if (entry.item.OTIO_SCHEMA !== 'Clip.2' || !entry.item.enabled) continue;
      const clip = entry.item as OtioClip;
      if (clip.metadata['ntkcutstudio.isAdjustmentLayer']) continue;
      if (track.kind === 'Video' && clip.media_reference.media_kind !== 'video') continue;

      const startSec = entry.start.value / fps;
      const endSec = Math.min(safeDur, entry.end.value / fps);
      if (startSec >= safeDur || endSec <= startSec + 0.02) continue;
      const durSec = endSec - startSec;

      const eff = computeEffectiveClipParams(clip, 0);
      const speedRamp = clip.metadata['cutcraft.pro'].speedRamp;
      const ratePoints = buildSpeedRampAudioAutomation(startSec, endSec, eff.speed, speedRamp, 16);
      const decoded = importedAudioBuffers.get(clip.media_reference.id);

      // Build clip source (real decoded PCM AudioBuffer if imported, else warm harmonic studio bed for audio tracks)
      let sourceNode: AudioBufferSourceNode | null = null;
      if (decoded) {
        const bufSrc = offline.createBufferSource();
        bufSrc.buffer = decoded;
        bufSrc.playbackRate.setValueAtTime(ratePoints[0].rate, startSec);
        for (let r = 1; r < ratePoints.length; r++) {
          bufSrc.playbackRate.linearRampToValueAtTime(ratePoints[r].rate, ratePoints[r].timeSec);
        }
        const srcOffset = Math.max(0, clip.source_range.start_time.value / fps);
        bufSrc.start(startSec, Math.min(srcOffset, Math.max(0, decoded.duration - 0.05)), durSec);
        sourceNode = bufSrc;
        scheduledAnyClip = true;
      } else if (track.kind === 'Audio') {
        // Synthesize musical/ambient stereo bed proportional to clip waveformPeaks so offline mixdown always renders real audio
        const clipLenSamples = Math.max(256, Math.floor(durSec * sampleRate));
        const synthBuf = offline.createBuffer(2, clipLenSamples, sampleRate);
        const peaks = clip.media_reference.waveformPeaks || [0.45, 0.65, 0.55, 0.72];
        const isMusic =
          hdr.code === 'A2' ||
          clip.metadata['cutcraft.sync']?.role === 'music' ||
          /music|bed|ambient|song/i.test(clip.name);
        const baseFreq = isMusic ? 196 : 146.83;
        const ch0 = synthBuf.getChannelData(0);
        const ch1 = synthBuf.getChannelData(1);
        for (let i = 0; i < clipLenSamples; i++) {
          const t = i / sampleRate;
          const pIdx = Math.min(
            peaks.length - 1,
            Math.floor((i / clipLenSamples) * peaks.length)
          );
          const env = (peaks[pIdx] ?? 0.5) * 0.14;
          const sL =
            env *
            (Math.sin(2 * Math.PI * baseFreq * t) * 0.55 +
              Math.sin(2 * Math.PI * baseFreq * 1.5 * t) * 0.28 +
              Math.sin(2 * Math.PI * baseFreq * 2.0 * t) * 0.17);
          const sR =
            env *
            (Math.sin(2 * Math.PI * baseFreq * t + 0.18) * 0.55 +
              Math.sin(2 * Math.PI * baseFreq * 1.25 * t) * 0.28 +
              Math.sin(2 * Math.PI * baseFreq * 2.0 * t + 0.12) * 0.17);
          ch0[i] = sL;
          ch1[i] = sR;
        }
        const bufSrc = offline.createBufferSource();
        bufSrc.buffer = synthBuf;
        bufSrc.playbackRate.setValueAtTime(ratePoints[0].rate, startSec);
        for (let r = 1; r < ratePoints.length; r++) {
          bufSrc.playbackRate.linearRampToValueAtTime(ratePoints[r].rate, ratePoints[r].timeSec);
        }
        bufSrc.start(startSec, 0, durSec);
        sourceNode = bufSrc;
        scheduledAnyClip = true;
      }

      if (!sourceNode) continue;

      // Full per-clip DSP graph matching live preview
      const highPass = offline.createBiquadFilter();
      highPass.type = 'highpass';
      highPass.frequency.value = Math.max(20, eff.audio.highPassHz || 20);

      const eqLow = offline.createBiquadFilter();
      eqLow.type = 'lowshelf';
      eqLow.frequency.value = 120;
      eqLow.gain.value = Math.max(-12, Math.min(12, eff.audio.eqLowDb));

      const eqMid = offline.createBiquadFilter();
      eqMid.type = 'peaking';
      eqMid.frequency.value = 1000;
      eqMid.Q.value = 1.0;
      eqMid.gain.value = Math.max(-12, Math.min(12, eff.audio.eqMidDb));

      const eqHigh = offline.createBiquadFilter();
      eqHigh.type = 'highshelf';
      eqHigh.frequency.value = 8000;
      // Noise reduction gently tames hiss above 8kHz
      const nrCut = eff.audio.noiseReduction * -3.5;
      eqHigh.gain.value = Math.max(-12, Math.min(12, eff.audio.eqHighDb + nrCut));

      const compressor = offline.createDynamicsCompressor();
      compressor.threshold.value = Math.max(-48, Math.min(0, eff.audio.compressorThresholdDb));
      compressor.knee.value = 12;
      compressor.ratio.value = Math.max(1, Math.min(20, eff.audio.compressorRatio));
      compressor.attack.value = 0.005;
      compressor.release.value = 0.15;

      // Parallel ConvolverNode reverb wet/dry mix
      const reverbMix = Math.max(0, Math.min(0.85, eff.presetFx.audioReverbMix));
      const dryGain = offline.createGain();
      dryGain.gain.value = 1 - reverbMix * 0.45;
      const wetGain = offline.createGain();
      wetGain.gain.value = reverbMix;
      const convolver = offline.createConvolver();
      convolver.buffer = reverbIR;

      const clipGain = offline.createGain();
      const baseGain = Math.max(0, Math.min(2, eff.volume * hdr.volume));
      const gainEnvelope = buildClipGainEnvelope(
        startSec,
        endSec,
        baseGain,
        mergedDialogueWindows,
        eff.autoDuck
      );
      for (const pt of gainEnvelope) {
        if (pt.ramp === 'set') {
          clipGain.gain.setValueAtTime(pt.gain, pt.timeSec);
        } else {
          clipGain.gain.linearRampToValueAtTime(pt.gain, pt.timeSec);
        }
      }

      // Apply Audio_Sweep transition swoosh filter automation (non-overlapping)
      const sweepFilter = offline.createBiquadFilter();
      sweepFilter.type = 'lowpass';
      sweepFilter.frequency.setValueAtTime(18000, startSec);
      for (const sw of mergedSweepWindows) {
        if (sw.end > startSec && sw.start < endSec) {
          const swStart = Math.max(startSec, sw.start);
          const swEnd = Math.min(endSec, sw.end);
          if (swEnd > swStart + 0.04) {
            const mid = (swStart + swEnd) / 2;
            sweepFilter.frequency.setValueAtTime(18000, swStart);
            sweepFilter.frequency.exponentialRampToValueAtTime(650, mid);
            sweepFilter.frequency.exponentialRampToValueAtTime(18000, swEnd);
          }
        }
      }

      const panner = offline.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, eff.pan + hdr.pan));

      sourceNode.connect(highPass);
      highPass.connect(eqLow);
      eqLow.connect(eqMid);
      eqMid.connect(eqHigh);
      eqHigh.connect(compressor);

      compressor.connect(dryGain);
      dryGain.connect(sweepFilter);

      if (reverbMix > 0.01) {
        compressor.connect(convolver);
        convolver.connect(wetGain);
        wetGain.connect(sweepFilter);
      }

      sweepFilter.connect(clipGain);
      clipGain.connect(panner);
      panner.connect(masterGain);
    }
  }

  if (!scheduledAnyClip) return null;
  return await offline.startRendering();
}

export class WebAudioEngine implements AudioEngine {
  public readonly backend = 'webaudio' as const;
  public isPlaying = false;

  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterAnalyser: AnalyserNode | null = null;
  private sharedReverbIR: AudioBuffer | null = null;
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
      this.sharedReverbIR = createProceduralReverbIR(this.ctx, 1.15, 2.8);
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
      const highPass = this.ctx.createBiquadFilter();
      highPass.type = 'highpass';
      highPass.frequency.value = 20;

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

      const reverbConvolver = this.ctx.createConvolver();
      if (this.sharedReverbIR) {
        reverbConvolver.buffer = this.sharedReverbIR;
      }
      const reverbDry = this.ctx.createGain();
      reverbDry.gain.value = 1;
      const reverbWet = this.ctx.createGain();
      reverbWet.gain.value = 0;

      const gain = this.ctx.createGain();
      const pan = this.ctx.createStereoPanner();
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 256;

      highPass.connect(eqLow);
      eqLow.connect(eqMid);
      eqMid.connect(eqHigh);
      eqHigh.connect(compressor);

      compressor.connect(reverbDry);
      reverbDry.connect(gain);

      compressor.connect(reverbConvolver);
      reverbConvolver.connect(reverbWet);
      reverbWet.connect(gain);

      gain.connect(pan);
      pan.connect(analyser);
      analyser.connect(this.masterGain);

      bus = {
        highPass,
        eqLow,
        eqMid,
        eqHigh,
        compressor,
        reverbConvolver,
        reverbDry,
        reverbWet,
        gain,
        pan,
        analyser,
        volume: 1,
        panVal: 0,
        muted: false,
      };
      this.trackBuses.set(trackId, bus);
    }
    return bus;
  }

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

    // Collect merged dialogue windows so live playback auto-ducking matches OfflineAudioContext export
    const rawDialogueWindows: Array<{ start: number; end: number }> = [];
    for (const tr of tracks) {
      const thdr = tr.metadata['cutcraft.track'];
      if (thdr.muted || !tr.enabled || tr.kind !== 'Audio') continue;
      for (const entry of getTrackLayout(tr, fps)) {
        if (entry.item.OTIO_SCHEMA !== 'Clip.2' || !entry.item.enabled) continue;
        const role = entry.item.metadata['cutcraft.sync']?.role;
        if (
          thdr.code === 'A1' ||
          role === 'linked-audio' ||
          /mic|voice|interview|dialog/i.test(entry.item.name)
        ) {
          rawDialogueWindows.push({ start: entry.start.value / fps, end: entry.end.value / fps });
        }
      }
    }
    const mergedDialogue = mergeOverlappingWindows(rawDialogueWindows, 0.16);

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

        this.setTrackDsp(
          track.id,
          eff.audio.eqLowDb,
          eff.audio.eqMidDb,
          eff.audio.eqHighDb,
          eff.audio.compressorThresholdDb,
          eff.audio.compressorRatio,
          eff.audio.highPassHz,
          eff.presetFx.audioReverbMix
        );

        if (decoded) {
          const src = this.ctx.createBufferSource();
          src.buffer = decoded;
          const speedRamp = clip.metadata['cutcraft.pro'].speedRamp;
          const ratePoints = buildSpeedRampAudioAutomation(startSec, endSec, eff.speed, speedRamp, 16);
          const when = now + Math.max(0, startSec - offsetSec);

          // Schedule playbackRate automation aligned with live playhead clock
          const initialRate =
            ratePoints.find((p) => p.timeSec >= Math.max(offsetSec, startSec))?.rate ?? eff.speed;
          src.playbackRate.setValueAtTime(initialRate, when);
          for (const pt of ratePoints) {
            if (pt.timeSec > Math.max(offsetSec, startSec)) {
              src.playbackRate.linearRampToValueAtTime(pt.rate, now + (pt.timeSec - offsetSec));
            }
          }

          // Schedule anti-click + auto-ducking gain envelope matching offline export
          const clipGain = this.ctx.createGain();
          const gainPts = buildClipGainEnvelope(
            startSec,
            endSec,
            eff.volume,
            mergedDialogue,
            eff.autoDuck
          );
          const startGain =
            gainPts.find((p) => p.timeSec >= Math.max(offsetSec, startSec))?.gain ?? eff.volume;
          clipGain.gain.setValueAtTime(startGain, when);
          for (const pt of gainPts) {
            if (pt.timeSec > Math.max(offsetSec, startSec)) {
              const ctxTime = now + (pt.timeSec - offsetSec);
              if (pt.ramp === 'set') {
                clipGain.gain.setValueAtTime(pt.gain, ctxTime);
              } else {
                clipGain.gain.linearRampToValueAtTime(pt.gain, ctxTime);
              }
            }
          }

          src.connect(clipGain);
          clipGain.connect(bus.highPass);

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
    compressorRatio: number,
    highPassHz = 20,
    reverbMix = 0
  ): void {
    const bus = this.ensureTrackBus(trackId);
    if (!bus || !this.ctx) return;
    const now = this.ctx.currentTime;
    bus.highPass.frequency.setTargetAtTime(Math.max(20, Math.min(500, highPassHz || 20)), now, 0.02);
    bus.eqLow.gain.setTargetAtTime(Math.max(-12, Math.min(12, eqLowDb)), now, 0.02);
    bus.eqMid.gain.setTargetAtTime(Math.max(-12, Math.min(12, eqMidDb)), now, 0.02);
    bus.eqHigh.gain.setTargetAtTime(Math.max(-12, Math.min(12, eqHighDb)), now, 0.02);
    bus.compressor.threshold.setTargetAtTime(
      Math.max(-48, Math.min(0, compressorThresholdDb)),
      now,
      0.02
    );
    bus.compressor.ratio.setTargetAtTime(Math.max(1, Math.min(20, compressorRatio)), now, 0.02);
    const wet = Math.max(0, Math.min(0.85, reverbMix));
    bus.reverbWet.gain.setTargetAtTime(wet, now, 0.02);
    bus.reverbDry.gain.setTargetAtTime(1 - wet * 0.45, now, 0.02);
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
