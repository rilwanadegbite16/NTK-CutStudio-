/**
 * Deterministic initial NLE project shared across Simple Mode, Pro Mode, and Mobile PWA.
 * Every clip has realistic waveform peaks, rational frame ranges, and synthetic scene descriptors
 * so WebGPU/WebGL2 compositing, scopes, audio meters, and AI tools work immediately offline.
 */

import {
  MediaReference,
  OtioClip,
  OtioTimeline,
  OtioTransition,
  defaultProMetadata,
  defaultSimpleModifiers,
} from './otioSchema';
import { rationalTime, timeRange, zeroTime } from './rationalTime';

/** Generate deterministic speech/music waveform with realistic silent pauses for DSP detection. */
export function generateDeterministicWaveform(
  seed: number,
  buckets: number,
  includeSilences = false
): number[] {
  const peaks: number[] = [];
  for (let i = 0; i < buckets; i++) {
    const t = i / buckets;
    // Deterministic hash wave
    const w1 = Math.abs(Math.sin((i + seed * 17) * 0.42));
    const w2 = Math.abs(Math.cos((i + seed * 31) * 0.19));
    const w3 = Math.abs(Math.sin((i + seed * 7) * 1.13));
    let amp = (w1 * 0.5 + w2 * 0.3 + w3 * 0.2);

    if (includeSilences) {
      // Inject two clean silence valleys (~1.2s each) so AI Silence Detector finds real pauses
      if ((t > 0.26 && t < 0.34) || (t > 0.64 && t < 0.72)) {
        amp = 0.018 + (i % 3) * 0.004;
      }
    }
    peaks.push(Number(Math.min(1, Math.max(0.01, amp)).toFixed(3)));
  }
  return peaks;
}

export function createSeedMediaBin(fps = 30): MediaReference[] {
  return [
    {
      OTIO_SCHEMA: 'ExternalReference.1',
      id: 'media-beach-guitar',
      name: 'Main_Interview_Scene_01',
      target_url: 'synthetic://beach-guitar',
      proxy_url: 'synthetic://beach-guitar?proxy=1',
      available_range: timeRange(zeroTime(fps), rationalTime(fps * 28, fps)),
      media_kind: 'video',
      syntheticScene: 'beach-guitar',
      width: 1920,
      height: 1080,
      fps,
      sampleRate: 48000,
      channels: 2,
      waveformPeaks: generateDeterministicWaveform(1, 160, true),
      binFolder: 'Footage',
      fileSizeBytes: 184_320_000,
      metadata: { codec: 'H.264 / AAC', colorSpace: 'Rec.709', camera: 'FX3 24mm' },
    },
    {
      OTIO_SCHEMA: 'ExternalReference.1',
      id: 'media-bridge-interview',
      name: 'Interview_01_RAW',
      target_url: 'synthetic://bridge-interview',
      proxy_url: 'synthetic://bridge-interview?proxy=1',
      available_range: timeRange(zeroTime(fps), rationalTime(fps * 24, fps)),
      media_kind: 'video',
      syntheticScene: 'bridge-interview',
      width: 3840,
      height: 2160,
      fps,
      sampleRate: 48000,
      channels: 2,
      waveformPeaks: generateDeterministicWaveform(2, 140, true),
      binFolder: 'Footage',
      fileSizeBytes: 412_800_000,
      metadata: { codec: 'ProRes 422', colorSpace: 'Rec.709', camera: 'A7S III 35mm' },
    },
    {
      OTIO_SCHEMA: 'ExternalReference.1',
      id: 'media-broll-layered',
      name: 'Interview_B-Roll_Layered',
      target_url: 'synthetic://broll-city',
      proxy_url: 'synthetic://broll-city?proxy=1',
      available_range: timeRange(zeroTime(fps), rationalTime(fps * 16, fps)),
      media_kind: 'video',
      syntheticScene: 'broll-city',
      width: 1920,
      height: 1080,
      fps,
      binFolder: 'B-Roll',
      fileSizeBytes: 98_400_000,
      metadata: { codec: 'H.264', colorSpace: 'Rec.709', lens: '50mm f/1.4' },
    },
    {
      OTIO_SCHEMA: 'ExternalReference.1',
      id: 'media-sunset-drone',
      name: 'Sunset_Coast_Outro',
      target_url: 'synthetic://sunset-drone',
      proxy_url: 'synthetic://sunset-drone?proxy=1',
      available_range: timeRange(zeroTime(fps), rationalTime(fps * 18, fps)),
      media_kind: 'video',
      syntheticScene: 'sunset-drone',
      width: 3840,
      height: 2160,
      fps,
      binFolder: 'B-Roll',
      fileSizeBytes: 245_000_000,
      metadata: { codec: 'HEVC 10-bit', colorSpace: 'Rec.709', drone: 'Mavic 3 Pro' },
    },
    {
      OTIO_SCHEMA: 'ExternalReference.1',
      id: 'media-ocean-walk',
      name: 'Ocean_Walk_Wide',
      target_url: 'synthetic://ocean-walk',
      proxy_url: 'synthetic://ocean-walk?proxy=1',
      available_range: timeRange(zeroTime(fps), rationalTime(fps * 15, fps)),
      media_kind: 'video',
      syntheticScene: 'ocean-walk',
      width: 1920,
      height: 1080,
      fps,
      binFolder: 'Footage',
      fileSizeBytes: 112_000_000,
      metadata: { codec: 'H.264', colorSpace: 'Rec.709' },
    },
    {
      OTIO_SCHEMA: 'ExternalReference.1',
      id: 'media-acoustic-close',
      name: 'Acoustic_Fretboard_CU',
      target_url: 'synthetic://acoustic-closeup',
      proxy_url: 'synthetic://acoustic-closeup?proxy=1',
      available_range: timeRange(zeroTime(fps), rationalTime(fps * 12, fps)),
      media_kind: 'video',
      syntheticScene: 'acoustic-closeup',
      width: 1920,
      height: 1080,
      fps,
      binFolder: 'B-Roll',
      fileSizeBytes: 86_500_000,
      metadata: { codec: 'H.264', colorSpace: 'Rec.709' },
    },
    {
      OTIO_SCHEMA: 'ExternalReference.1',
      id: 'media-cafe-reel',
      name: 'Golden_Hour_Portrait',
      target_url: 'synthetic://cafe-reel',
      proxy_url: 'synthetic://cafe-reel?proxy=1',
      available_range: timeRange(zeroTime(fps), rationalTime(fps * 14, fps)),
      media_kind: 'video',
      syntheticScene: 'cafe-reel',
      width: 1920,
      height: 1080,
      fps,
      binFolder: 'Footage',
      fileSizeBytes: 94_200_000,
      metadata: { codec: 'H.264', colorSpace: 'Rec.709' },
    },
    {
      OTIO_SCHEMA: 'ExternalReference.1',
      id: 'media-lavalier-audio',
      name: 'Lavalier_Mic_Track',
      target_url: 'synthetic://audio-lavalier',
      available_range: timeRange(zeroTime(fps), rationalTime(fps * 30, fps)),
      media_kind: 'audio',
      syntheticScene: 'studio-mic',
      width: 1920,
      height: 1080,
      fps,
      sampleRate: 48000,
      channels: 2,
      waveformPeaks: generateDeterministicWaveform(4, 180, true),
      binFolder: 'Audio',
      fileSizeBytes: 18_400_000,
      metadata: { format: 'WAV 24-bit 48kHz', mic: 'Sennheiser MKH 416' },
    },
    {
      OTIO_SCHEMA: 'ExternalReference.1',
      id: 'media-sfx-bridge',
      name: 'SFX_Ambiance_Bridge',
      target_url: 'synthetic://audio-ambiance',
      available_range: timeRange(zeroTime(fps), rationalTime(fps * 30, fps)),
      media_kind: 'audio',
      syntheticScene: 'studio-mic',
      width: 1920,
      height: 1080,
      fps,
      sampleRate: 48000,
      channels: 2,
      waveformPeaks: generateDeterministicWaveform(9, 180, false),
      binFolder: 'Audio',
      fileSizeBytes: 14_200_000,
      metadata: { format: 'WAV 24-bit 48kHz', type: 'Ambient Bed' },
    },
  ];
}

export function createSeedTimeline(): OtioTimeline {
  const fps = 30;
  const bin = createSeedMediaBin(fps);
  const mainVideo = bin[0]; // beach-guitar
  const brollVideo = bin[2]; // broll-city
  const outroVideo = bin[3]; // sunset-drone
  const lavAudio = bin[7]; // lavalier
  const sfxAudio = bin[8]; // ambiance

  const titleMedia: MediaReference = {
    OTIO_SCHEMA: 'GeneratorReference.1',
    id: 'media-title-lower-third',
    name: 'Title Overlay — Acoustic Vlog',
    target_url: 'generator://title',
    available_range: timeRange(zeroTime(fps), rationalTime(fps * 12, fps)),
    media_kind: 'text',
    width: 1920,
    height: 1080,
    fps,
    binFolder: 'Graphics',
    metadata: {},
  };

  const mainClip: OtioClip = {
    OTIO_SCHEMA: 'Clip.2',
    id: 'clip-main-01',
    name: 'Main_Interview_Scene_01',
    media_reference: mainVideo,
    source_range: timeRange(rationalTime(0, fps), rationalTime(fps * 16, fps)), // 480f = 16s
    effects: [
      {
        OTIO_SCHEMA: 'Effect.1',
        id: 'fx-cinematic-lut',
        name: 'Rec.709 Film Curve',
        effect_name: 'color_curve',
        enabled: true,
        sourceMode: 'pro',
        metadata: { strength: 0.65 },
      },
    ],
    markers: [],
    enabled: true,
    metadata: {
      'cutcraft.pro': defaultProMetadata({
        hasProEdits: false,
        color: {
          exposure: 0.04,
          contrast: 1.06,
          saturation: 1.08,
          temperature: 0.05,
          tint: 0,
          glow: 0.25,
          aiAutoEnhance: false,
        },
        audio: {
          volume: 0.85,
          pan: 0,
          highPassHz: 80,
          noiseReduction: 0.2,
          eqLowDb: -1.5,
          eqMidDb: 1.5,
          eqHighDb: 2.0,
          compressorThresholdDb: -18,
          compressorRatio: 3.0,
          autoDuck: false,
          routingBus: 'Dialogue',
        },
        keyframes: {
          scaleX: [
            { id: 'kf-s1', time: rationalTime(0, fps), value: 1.0, easing: 'ease-in-out', handles: [0.42, 0, 0.58, 1] },
            { id: 'kf-s2', time: rationalTime(fps * 8, fps), value: 1.06, easing: 'bezier', handles: [0.3, 0.05, 0.6, 0.95] },
            { id: 'kf-s3', time: rationalTime(fps * 15, fps), value: 1.02, easing: 'ease-out', handles: [0.2, 0.8, 0.4, 1] },
          ],
          opacity: [
            { id: 'kf-o1', time: rationalTime(0, fps), value: 1.0, easing: 'linear' },
            { id: 'kf-o2', time: rationalTime(fps * 16, fps), value: 1.0, easing: 'linear' },
          ],
        },
      }),
      'cutcraft.simple': defaultSimpleModifiers(),
      'cutcraft.sync': { role: 'primary' },
      'cutcraft.colorTag': 'emerald',
    },
  };

  const dissolveTransition: OtioTransition = {
    OTIO_SCHEMA: 'Transition.1',
    id: 'tr-fade-01',
    name: 'Fade Dissolve',
    transition_type: 'SMPTE_Dissolve',
    in_offset: rationalTime(15, fps),
    out_offset: rationalTime(15, fps),
    metadata: {},
  };

  const outroClip: OtioClip = {
    OTIO_SCHEMA: 'Clip.2',
    id: 'clip-outro-02',
    name: 'Sunset_Coast_Outro',
    media_reference: outroVideo,
    source_range: timeRange(rationalTime(0, fps), rationalTime(fps * 8, fps)), // 240f = 8s
    effects: [],
    markers: [],
    enabled: true,
    metadata: {
      'cutcraft.pro': defaultProMetadata(),
      'cutcraft.simple': defaultSimpleModifiers(),
      'cutcraft.sync': { role: 'primary' },
      'cutcraft.colorTag': 'emerald',
    },
  };

  const textOverlayClip: OtioClip = {
    OTIO_SCHEMA: 'Clip.2',
    id: 'clip-text-01',
    name: 'Coastal Acoustic Session',
    media_reference: titleMedia,
    source_range: timeRange(rationalTime(0, fps), rationalTime(fps * 7, fps)),
    effects: [],
    markers: [],
    enabled: true,
    metadata: {
      'cutcraft.pro': defaultProMetadata({
        textOverlay: {
          text: 'Coastal Acoustic Session — Live Take',
          fontSize: 40,
          color: '#ffffff',
          backgroundColor: 'rgba(19, 21, 26, 0.72)',
          positionY: 0.82,
          fontWeight: 700,
        },
      }),
      'cutcraft.simple': defaultSimpleModifiers(),
      'cutcraft.sync': { role: 'overlay', linkedClipId: 'clip-main-01', linkOffsetFrames: fps * 2 },
      'cutcraft.colorTag': 'amber',
    },
  };

  const brollOverlayClip: OtioClip = {
    OTIO_SCHEMA: 'Clip.2',
    id: 'clip-broll-01',
    name: 'Interview_B-Roll_Layered',
    media_reference: brollVideo,
    source_range: timeRange(rationalTime(0, fps), rationalTime(fps * 6, fps)),
    effects: [],
    markers: [],
    enabled: true,
    metadata: {
      'cutcraft.pro': defaultProMetadata({
        hasProEdits: true,
        transform: {
          positionX: 0.18,
          positionY: -0.14,
          scaleX: 0.42,
          scaleY: 0.42,
          rotation: 0,
          anchorX: 0.5,
          anchorY: 0.5,
          opacity: 0.94,
        },
        keyframes: {
          opacity: [
            { id: 'kf-br1', time: rationalTime(0, fps), value: 0.0, easing: 'ease-out' },
            { id: 'kf-br2', time: rationalTime(18, fps), value: 0.94, easing: 'bezier', handles: [0.32, 0.1, 0.62, 0.95] },
            { id: 'kf-br3', time: rationalTime(fps * 5.5, fps), value: 0.94, easing: 'ease-in' },
            { id: 'kf-br4', time: rationalTime(fps * 6, fps), value: 0.0, easing: 'linear' },
          ],
        },
      }),
      'cutcraft.simple': defaultSimpleModifiers(),
      'cutcraft.sync': { role: 'overlay', linkedClipId: 'clip-main-01', linkOffsetFrames: fps * 10 },
      'cutcraft.colorTag': 'blue',
    },
  };

  const linkedAudioClip: OtioClip = {
    OTIO_SCHEMA: 'Clip.2',
    id: 'clip-audio-linked-01',
    name: 'Lavalier_Mic_Track',
    media_reference: lavAudio,
    source_range: timeRange(rationalTime(0, fps), rationalTime(fps * 16, fps)),
    effects: [],
    markers: [],
    enabled: true,
    metadata: {
      'cutcraft.pro': defaultProMetadata({
        audio: {
          volume: 0.92,
          pan: 0,
          highPassHz: 90,
          noiseReduction: 0.35,
          eqLowDb: -2.0,
          eqMidDb: 2.5,
          eqHighDb: 1.5,
          compressorThresholdDb: -20,
          compressorRatio: 3.5,
          autoDuck: false,
          routingBus: 'Dialogue',
        },
      }),
      'cutcraft.simple': defaultSimpleModifiers(),
      'cutcraft.sync': { role: 'linked-audio', linkedClipId: 'clip-main-01', linkOffsetFrames: 0 },
      'cutcraft.colorTag': 'blue',
    },
  };

  const ambianceClip: OtioClip = {
    OTIO_SCHEMA: 'Clip.2',
    id: 'clip-audio-sfx-01',
    name: 'SFX_Ambiance_Bridge',
    media_reference: sfxAudio,
    source_range: timeRange(rationalTime(0, fps), rationalTime(fps * 24, fps)),
    effects: [],
    markers: [],
    enabled: true,
    metadata: {
      'cutcraft.pro': defaultProMetadata({
        audio: {
          volume: 0.58,
          pan: 0,
          highPassHz: 40,
          noiseReduction: 0.1,
          eqLowDb: 1.0,
          eqMidDb: -1.0,
          eqHighDb: 0.5,
          compressorThresholdDb: -16,
          compressorRatio: 2.0,
          autoDuck: true,
          routingBus: 'SFX',
        },
      }),
      'cutcraft.simple': defaultSimpleModifiers(),
      'cutcraft.sync': { role: 'sfx' },
      'cutcraft.colorTag': 'teal',
    },
  };

  return {
    OTIO_SCHEMA: 'Timeline.1',
    id: 'proj-epic-vlog-01',
    name: 'My Epic Vlog',
    global_start_time: zeroTime(fps),
    tracks: {
      OTIO_SCHEMA: 'Stack.1',
      id: 'root-stack-01',
      name: 'Sequence_01_Comp_Final',
      children: [
        {
          OTIO_SCHEMA: 'Track.1',
          id: 'track-v2',
          name: 'Interview_B-Roll_Layered',
          kind: 'Video',
          enabled: true,
          effects: [],
          markers: [],
          children: [
            {
              OTIO_SCHEMA: 'Gap.1',
              id: 'gap-v2-init',
              name: 'Gap',
              source_range: timeRange(zeroTime(fps), rationalTime(fps * 2, fps)),
              effects: [],
              markers: [],
              metadata: {},
            },
            textOverlayClip,
            {
              OTIO_SCHEMA: 'Gap.1',
              id: 'gap-v2-mid',
              name: 'Gap',
              source_range: timeRange(zeroTime(fps), rationalTime(fps * 1, fps)),
              effects: [],
              markers: [],
              metadata: {},
            },
            brollOverlayClip,
          ],
          metadata: {
            'cutcraft.track': {
              code: 'V2',
              locked: false,
              muted: false,
              solo: false,
              syncLocked: true,
              targetPatched: false,
              volume: 1,
              pan: 0,
            },
          },
        },
        {
          OTIO_SCHEMA: 'Track.1',
          id: 'track-v1',
          name: 'Main_Interview_Scene_01',
          kind: 'Video',
          enabled: true,
          effects: [],
          markers: [],
          children: [mainClip, dissolveTransition, outroClip],
          metadata: {
            'cutcraft.track': {
              code: 'V1',
              locked: false,
              muted: false,
              solo: false,
              syncLocked: true,
              targetPatched: true,
              volume: 0.85,
              pan: 0,
            },
          },
        },
        {
          OTIO_SCHEMA: 'Track.1',
          id: 'track-a2',
          name: 'SFX_Ambiance_Bridge',
          kind: 'Audio',
          enabled: true,
          effects: [],
          markers: [],
          children: [ambianceClip],
          metadata: {
            'cutcraft.track': {
              code: 'A2',
              locked: false,
              muted: false,
              solo: false,
              syncLocked: true,
              targetPatched: false,
              volume: 0.72,
              pan: 0,
              noiseReduction: true,
            },
          },
        },
        {
          OTIO_SCHEMA: 'Track.1',
          id: 'track-a1',
          name: 'Lavalier_Mic_Track',
          kind: 'Audio',
          enabled: true,
          effects: [],
          markers: [],
          children: [linkedAudioClip],
          metadata: {
            'cutcraft.track': {
              code: 'A1',
              locked: false,
              muted: false,
              solo: false,
              syncLocked: true,
              targetPatched: true,
              volume: 0.9,
              pan: 0,
            },
          },
        },
      ],
      effects: [],
      markers: [],
      metadata: {},
    },
    metadata: {
      'cutcraft.settings': {
        fps,
        width: 1920,
        height: 1080,
        aspectRatio: '16:9',
        previewResolution: '1/2',
        useProxies: false,
        snapEnabled: true,
        linkSelection: true,
        masterVolume: 0.92,
        masterMuted: false,
      },
      'cutcraft.mediaBin': [...bin, titleMedia],
      'cutcraft.transcript': [
        {
          id: 'tr-seg-1',
          start: rationalTime(fps * 1, fps),
          end: rationalTime(fps * 4.5, fps),
          text: 'Welcome back to the coastal acoustic session.',
          speaker: 'Host',
          confidence: 0.98,
        },
        {
          id: 'tr-seg-2',
          start: rationalTime(fps * 5.2, fps),
          end: rationalTime(fps * 9.5, fps),
          text: 'We brought the portable rig down to the shoreline at golden hour.',
          speaker: 'Host',
          confidence: 0.96,
        },
        {
          id: 'tr-seg-3',
          start: rationalTime(fps * 11, fps),
          end: rationalTime(fps * 15.5, fps),
          text: 'Listen to how clean the guitar resonates over the ocean breeze.',
          speaker: 'Host',
          confidence: 0.97,
        },
      ],
      'cutcraft.markers': [
        {
          OTIO_SCHEMA: 'Marker.2',
          id: 'mk-intro',
          name: 'Chorus Hook',
          color: 'CYAN',
          marked_range: timeRange(rationalTime(fps * 6, fps), rationalTime(1, fps)),
          metadata: {},
        },
        {
          OTIO_SCHEMA: 'Marker.2',
          id: 'mk-outro',
          name: 'Sunset Transition',
          color: 'ORANGE',
          marked_range: timeRange(rationalTime(fps * 16, fps), rationalTime(1, fps)),
          metadata: {},
        },
      ],
      'cutcraft.version': '1.0.0',
    },
  };
}

/**
 * Create a clean, blank OTIO project ready for a user's own imported footage,
 * photos, audio, slideshows, and titles.
 */
export function createBlankTimeline(options?: {
  name?: string;
  aspectRatio?: '16:9' | '9:16' | '1:1';
  fps?: number;
  includeStockBin?: boolean;
}): OtioTimeline {
  const fps = options?.fps || 30;
  const aspectRatio = options?.aspectRatio || '16:9';
  const width = aspectRatio === '9:16' ? 1080 : aspectRatio === '1:1' ? 1080 : 1920;
  const height = aspectRatio === '9:16' ? 1920 : aspectRatio === '1:1' ? 1080 : 1080;
  const id = `proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const name = (options?.name || 'Untitled Project').trim() || 'Untitled Project';

  return {
    OTIO_SCHEMA: 'Timeline.1',
    id,
    name,
    global_start_time: zeroTime(fps),
    tracks: {
      OTIO_SCHEMA: 'Stack.1',
      id: `root-stack-${id}`,
      name: `${name.replace(/\s+/g, '_')}_Seq_01`,
      children: [
        {
          OTIO_SCHEMA: 'Track.1',
          id: 'track-v2',
          name: 'Overlay / Titles',
          kind: 'Video',
          enabled: true,
          effects: [],
          markers: [],
          children: [],
          metadata: {
            'cutcraft.track': {
              code: 'V2',
              locked: false,
              muted: false,
              solo: false,
              syncLocked: true,
              targetPatched: false,
              volume: 1,
              pan: 0,
            },
          },
        },
        {
          OTIO_SCHEMA: 'Track.1',
          id: 'track-v1',
          name: 'Main Video',
          kind: 'Video',
          enabled: true,
          effects: [],
          markers: [],
          children: [],
          metadata: {
            'cutcraft.track': {
              code: 'V1',
              locked: false,
              muted: false,
              solo: false,
              syncLocked: true,
              targetPatched: true,
              volume: 1,
              pan: 0,
            },
          },
        },
        {
          OTIO_SCHEMA: 'Track.1',
          id: 'track-a2',
          name: 'SFX & Ambience',
          kind: 'Audio',
          enabled: true,
          effects: [],
          markers: [],
          children: [],
          metadata: {
            'cutcraft.track': {
              code: 'A2',
              locked: false,
              muted: false,
              solo: false,
              syncLocked: true,
              targetPatched: false,
              volume: 0.8,
              pan: 0,
            },
          },
        },
        {
          OTIO_SCHEMA: 'Track.1',
          id: 'track-a1',
          name: 'Main Audio / Music',
          kind: 'Audio',
          enabled: true,
          effects: [],
          markers: [],
          children: [],
          metadata: {
            'cutcraft.track': {
              code: 'A1',
              locked: false,
              muted: false,
              solo: false,
              syncLocked: true,
              targetPatched: true,
              volume: 1,
              pan: 0,
            },
          },
        },
      ],
      effects: [],
      markers: [],
      metadata: {},
    },
    metadata: {
      'cutcraft.settings': {
        fps,
        width,
        height,
        aspectRatio,
        previewResolution: '1/2',
        useProxies: false,
        snapEnabled: true,
        linkSelection: true,
        masterVolume: 0.92,
        masterMuted: false,
      },
      'cutcraft.mediaBin': options?.includeStockBin ? createSeedMediaBin(fps) : [],
      'cutcraft.transcript': [],
      'cutcraft.markers': [],
      'cutcraft.version': '1.0.0',
    },
  };
}

