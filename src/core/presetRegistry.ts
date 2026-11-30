/**
 * Unified Video Effects, Transitions, Composable Preset Stack, and Shortcut Keymap Registry.
 * Pure zero-DOM kernel module (portable 1:1 to Rust / Antigravity `nle-core`).
 *
 * Inspired by CapCut, Wondershare Filmora, CyberLink PowerDirector 2027,
 * Adobe Premiere Pro, and DaVinci Resolve.
 */

import { CubeLutData, buildBuiltIn3dLut } from './cubeLut';

export type PresetCategory =
  | 'trending'
  | 'cinematic'
  | 'color'
  | 'transitions'
  | 'motion'
  | 'text'
  | 'audio'
  | 'custom';

export type PresetBlendMode = 'normal' | 'screen' | 'multiply' | 'overlay' | 'soft-light';

export type RichTransitionType =
  | 'SMPTE_Dissolve'
  | 'Dip_To_Black'
  | 'Dip_To_White'
  | 'Wipe_Left'
  | 'Slide_Push'
  | 'Smooth_Zoom'
  | 'Whip_Spin'
  | 'Flip_3D'
  | 'Light_Leak'
  | 'Film_Burn'
  | 'Glitch_RGB'
  | 'Audio_Sweep'
  | 'Audio_Crossfade';

export interface PresetEffectParams {
  // Color & Optical parameters (additive/multiplicative deltas scaled by stack intensity)
  exposure?: number; // -2..2
  contrast?: number; // delta around 0 (e.g. +0.2 -> 1.2)
  saturation?: number; // delta around 0 (e.g. -1.0 -> grayscale, +0.25 -> vivid)
  temperature?: number; // -1..1
  tint?: number; // -1..1
  glow?: number; // 0..1
  vignette?: number; // 0..1
  grain?: number; // 0..1
  sharpen?: number; // 0..1
  rgbSplit?: number; // 0..1
  motionBlur?: number; // 0..1
  tintOverlayHex?: string; // optional color wash for blend modes
  builtInLutStyle?: 'teal-orange' | 'kodak-2383' | 'fuji-eterna' | 'bleach-bypass';

  // Motion curve profile (procedural non-destructive motion offset over clip duration)
  motionPattern?: 'none' | 'ease-zoom-in' | 'cut-punch' | 'handheld-float' | 'social-pop';
  motionStrength?: number; // 0..1

  // Text / Caption style preset
  textAnimation?: 'none' | 'kinetic-pop' | 'slide-up' | 'cinema-fade' | 'karaoke-highlight';
  textFontSize?: number;
  textColor?: string;
  textBgColor?: string;
  textPositionY?: number;

  // Audio DSP preset deltas
  audioEqLowDb?: number;
  audioEqMidDb?: number;
  audioEqHighDb?: number;
  audioHighPassHz?: number;
  audioCompressorThresholdDb?: number;
  audioCompressorRatio?: number;
  audioNoiseReduction?: number;
  audioReverbMix?: number; // 0..1 subtle room ambience metadata
  audioAutoDuck?: boolean;
}

export interface PresetDefinition {
  id: string;
  name: string;
  shortDesc: string;
  category: Exclude<PresetCategory, 'transitions'>;
  tags: string[];
  previewGradient: string;
  accentHex: string;
  defaultIntensity: number; // 0..100
  defaultBlendMode: PresetBlendMode;
  params: PresetEffectParams;
  isUserCustom?: boolean;
  /** Optional bundled stack items when a user saves a multi-preset combination as a single preset */
  bundledStack?: PresetStackItem[];
  customLut?: CubeLutData;
}

export interface TransitionPresetDefinition {
  id: string;
  name: string;
  shortDesc: string;
  transitionType: RichTransitionType;
  category: 'Basic' | 'Dynamic' | '3D & Optical' | 'Stylized' | 'Audio-Synced';
  defaultDurationSec: number;
  previewGradient: string;
  accentHex: string;
  audioSweep?: boolean;
}

export interface PresetKeyframe {
  id: string;
  time: { OTIO_SCHEMA: 'RationalTime.1'; value: number; rate: number };
  value: number;
  easing: 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'bezier';
  handles?: [number, number, number, number];
}

/**
 * One composable layer in a clip's or adjustment layer's ordered preset stack.
 * Supports Premiere/DaVinci/Filmora-style multi-preset stacking with independent
 * toggle, 0-100% intensity, blend mode, parameter overrides, and per-parameter Bezier keyframes.
 */
export interface PresetStackItem {
  id: string;
  presetId: string;
  name: string;
  category: Exclude<PresetCategory, 'transitions'>;
  enabled: boolean;
  /** 0..100 strength slider */
  intensity: number;
  blendMode: PresetBlendMode;
  params: PresetEffectParams;
  customLut?: CubeLutData;
  /** Optional Bezier keyframes keyed by 'intensity' or any numeric PresetEffectParams key */
  keyframes?: Record<string, PresetKeyframe[]>;
}

/**
 * Serialized open JSON preset bundle format for importing/exporting custom presets
 * and keyboard shortcut profiles across devices and native Rust builds.
 */
export interface PresetBundleManifest {
  schema: 'ntkcutstudio.preset-bundle.v1';
  name: string;
  exportedAt: string;
  author?: string;
  notes?: string;
  presets: PresetDefinition[];
  shortcutProfile?: ShortcutProfileId;
}

export type ShortcutProfileId = 'default' | 'premiere' | 'davinci' | 'capcut';

export interface ShortcutProfile {
  id: ShortcutProfileId;
  name: string;
  description: string;
  bindings: {
    selectTool: string;
    bladeTool: string;
    rippleTool: string;
    rollTool: string;
    slipTool: string;
    slideTool: string;
    rateTool: string;
    razorAll: string;
    addMarker: string;
    playPause: string;
    copyAttributes: string;
    pasteAttributes: string;
    applyDefaultTransition: string;
  };
}

// ============================================================================
// Built-In Transitions Registry (12 Transitions — Works Offline Out of the Box)
// ============================================================================

export const BUILT_IN_TRANSITIONS: TransitionPresetDefinition[] = [
  {
    id: 'tr-cross-dissolve',
    name: 'Cross Dissolve',
    shortDesc: 'Classic smooth opacity blend between adjacent shots.',
    transitionType: 'SMPTE_Dissolve',
    category: 'Basic',
    defaultDurationSec: 0.7,
    previewGradient: 'linear-gradient(135deg, #2563eb 0%, #60a5fa 50%, #1e293b 100%)',
    accentHex: '#60a5fa',
  },
  {
    id: 'tr-dip-black',
    name: 'Dip to Black',
    shortDesc: 'Cinematic fade through pure black for scene breaks.',
    transitionType: 'Dip_To_Black',
    category: 'Basic',
    defaultDurationSec: 0.8,
    previewGradient: 'linear-gradient(90deg, #475569 0%, #020617 50%, #475569 100%)',
    accentHex: '#94a3b8',
  },
  {
    id: 'tr-dip-white',
    name: 'Dip to White',
    shortDesc: 'Clean flash-white transition for dreams, weddings & reels.',
    transitionType: 'Dip_To_White',
    category: 'Basic',
    defaultDurationSec: 0.65,
    previewGradient: 'linear-gradient(90deg, #334155 0%, #f8fafc 50%, #334155 100%)',
    accentHex: '#e2e8f0',
  },
  {
    id: 'tr-wipe-left',
    name: 'Directional Wipe',
    shortDesc: 'Crisp linear reveal sweeping cleanly across the frame.',
    transitionType: 'Wipe_Left',
    category: 'Basic',
    defaultDurationSec: 0.6,
    previewGradient: 'linear-gradient(90deg, #0ea5e9 0%, #0ea5e9 49%, #1e1b4b 51%, #1e1b4b 100%)',
    accentHex: '#38bdf8',
  },
  {
    id: 'tr-slide-push',
    name: 'Smooth Slide Push',
    shortDesc: 'Incoming clip physically pushes the outgoing shot offscreen.',
    transitionType: 'Slide_Push',
    category: 'Dynamic',
    defaultDurationSec: 0.55,
    previewGradient: 'linear-gradient(90deg, #10b981 0%, #047857 48%, #0f172a 52%, #3b82f6 100%)',
    accentHex: '#34d399',
  },
  {
    id: 'tr-smooth-zoom',
    name: 'Smooth Zoom Punch',
    shortDesc: 'CapCut-style eased scale punch with energetic velocity curve.',
    transitionType: 'Smooth_Zoom',
    category: 'Dynamic',
    defaultDurationSec: 0.5,
    previewGradient: 'radial-gradient(circle, #f59e0b 0%, #ea580c 45%, #1e1b4b 100%)',
    accentHex: '#fb923c',
  },
  {
    id: 'tr-whip-spin',
    name: 'Whip Spin',
    shortDesc: 'High-energy rotational camera whip with directional streak.',
    transitionType: 'Whip_Spin',
    category: 'Dynamic',
    defaultDurationSec: 0.5,
    previewGradient: 'conic-gradient(from 90deg, #6366f1, #ec4899, #06b6d4, #6366f1)',
    accentHex: '#a855f7',
  },
  {
    id: 'tr-flip-3d',
    name: '3D Perspective Flip',
    shortDesc: 'Foreshortened 3D card flip with specular highlight shading.',
    transitionType: 'Flip_3D',
    category: '3D & Optical',
    defaultDurationSec: 0.75,
    previewGradient: 'linear-gradient(115deg, #1d4ed8 0%, #93c5fd 45%, #0f172a 55%, #3b82f6 100%)',
    accentHex: '#60a5fa',
  },
  {
    id: 'tr-light-leak',
    name: 'Warm Light Leak',
    shortDesc: 'Organic anamorphic amber/rose lens flare wash across the cut.',
    transitionType: 'Light_Leak',
    category: '3D & Optical',
    defaultDurationSec: 0.7,
    previewGradient: 'radial-gradient(circle at 30% 35%, #fde68a 0%, #f97316 42%, #be123c 80%, #111827 100%)',
    accentHex: '#f97316',
  },
  {
    id: 'tr-film-burn',
    name: '16mm Film Burn',
    shortDesc: 'Analog projector exposure flash with scorched crimson bloom.',
    transitionType: 'Film_Burn',
    category: 'Stylized',
    defaultDurationSec: 0.75,
    previewGradient: 'radial-gradient(circle at 70% 50%, #fef08a 0%, #ef4444 45%, #450a0a 85%, #09090b 100%)',
    accentHex: '#ef4444',
  },
  {
    id: 'tr-glitch-rgb',
    name: 'Glitch / RGB Split',
    shortDesc: 'Chromatic red-cyan separation and digital scanline jitter.',
    transitionType: 'Glitch_RGB',
    category: 'Stylized',
    defaultDurationSec: 0.45,
    previewGradient: 'linear-gradient(135deg, #ef4444 0%, #111827 40%, #06b6d4 72%, #d946ef 100%)',
    accentHex: '#22d3ee',
  },
  {
    id: 'tr-audio-sweep',
    name: 'Audio-Synced Sweep',
    shortDesc: 'Rhythmic whoosh crossfade syncing visual glide with audio dip.',
    transitionType: 'Audio_Sweep',
    category: 'Audio-Synced',
    defaultDurationSec: 0.65,
    previewGradient: 'linear-gradient(135deg, #06b6d4 0%, #3b82f6 50%, #8b5cf6 100%)',
    accentHex: '#38bdf8',
    audioSweep: true,
  },
];

// ============================================================================
// Built-In Visual, Color, LUT, Motion, Text & Audio Presets
// ============================================================================

export const BUILT_IN_PRESETS: PresetDefinition[] = [
  // --- Trending / Social ---
  {
    id: 'preset-clean-social',
    name: 'Clean Social Crisp',
    shortDesc: 'Punchy Reels/TikTok clarity, lifted exposure & vivid skin tones.',
    category: 'trending',
    tags: ['social', 'crisp', 'reels', 'capcut'],
    previewGradient: 'linear-gradient(135deg, #0ea5e9 0%, #38bdf8 50%, #fbbf24 100%)',
    accentHex: '#38bdf8',
    defaultIntensity: 85,
    defaultBlendMode: 'normal',
    params: {
      exposure: 0.14,
      contrast: 0.14,
      saturation: 0.22,
      sharpen: 0.45,
      glow: 0.08,
    },
  },
  {
    id: 'preset-golden-dream',
    name: 'Golden Hour Dream',
    shortDesc: 'Warm halation bloom with sunset amber tones for travel vlogs.',
    category: 'trending',
    tags: ['warm', 'vlog', 'glow', 'travel'],
    previewGradient: 'linear-gradient(135deg, #f59e0b 0%, #fb7185 60%, #4c1d95 100%)',
    accentHex: '#fbbf24',
    defaultIntensity: 80,
    defaultBlendMode: 'screen',
    params: {
      exposure: 0.1,
      temperature: 0.36,
      saturation: 0.16,
      glow: 0.34,
      vignette: 0.18,
      tintOverlayHex: '#f59e0b',
    },
  },
  {
    id: 'preset-neon-cyber',
    name: 'Neon Cyber Split',
    shortDesc: 'Edgy night-city contrast with subtle RGB chromatic fringe.',
    category: 'trending',
    tags: ['cyber', 'rgb', 'glitch', 'night'],
    previewGradient: 'linear-gradient(135deg, #ec4899 0%, #6366f1 50%, #06b6d4 100%)',
    accentHex: '#ec4899',
    defaultIntensity: 75,
    defaultBlendMode: 'overlay',
    params: {
      contrast: 0.24,
      saturation: 0.28,
      temperature: -0.26,
      rgbSplit: 0.42,
      glow: 0.22,
      tintOverlayHex: '#7c3aed',
    },
  },

  // --- Cinematic & Built-in 3D LUT Emulations ---
  {
    id: 'preset-cinema-teal-orange',
    name: 'Teal & Orange 3D LUT',
    shortDesc: 'Blockbuster 3D LUT: cool teal shadows with warm skin highlights.',
    category: 'cinematic',
    tags: ['lut', 'cinema', 'davinci', 'teal-orange'],
    previewGradient: 'linear-gradient(135deg, #0f766e 0%, #0e7490 45%, #ea580c 100%)',
    accentHex: '#14b8a6',
    defaultIntensity: 90,
    defaultBlendMode: 'normal',
    params: {
      builtInLutStyle: 'teal-orange',
      contrast: 0.14,
      vignette: 0.22,
    },
  },
  {
    id: 'preset-kodak-2383',
    name: 'Kodak 2383 Film Print',
    shortDesc: 'Classic cinema print 3D LUT with organic 35mm grain & soft glow.',
    category: 'cinematic',
    tags: ['film', 'kodak', 'lut', 'vintage'],
    previewGradient: 'linear-gradient(135deg, #78350f 0%, #d97706 50%, #1e293b 100%)',
    accentHex: '#d97706',
    defaultIntensity: 85,
    defaultBlendMode: 'normal',
    params: {
      builtInLutStyle: 'kodak-2383',
      grain: 0.28,
      glow: 0.12,
      vignette: 0.2,
    },
  },
  {
    id: 'preset-fuji-eterna',
    name: 'Fuji Eterna Soft Cinema',
    shortDesc: 'Documentary 3D LUT with gentle highlight roll-off & calm greens.',
    category: 'cinematic',
    tags: ['fuji', 'documentary', 'lut', 'soft'],
    previewGradient: 'linear-gradient(135deg, #065f46 0%, #0d9488 55%, #64748b 100%)',
    accentHex: '#10b981',
    defaultIntensity: 85,
    defaultBlendMode: 'normal',
    params: {
      builtInLutStyle: 'fuji-eterna',
      contrast: -0.05,
      saturation: -0.06,
      grain: 0.14,
    },
  },
  {
    id: 'preset-vintage-super8',
    name: 'Vintage Super 8',
    shortDesc: 'Nostalgic warm fade, textured grain & cozy lens vignette.',
    category: 'cinematic',
    tags: ['retro', 'vintage', '8mm', 'film'],
    previewGradient: 'linear-gradient(135deg, #92400e 0%, #b45309 45%, #451a03 100%)',
    accentHex: '#f59e0b',
    defaultIntensity: 80,
    defaultBlendMode: 'soft-light',
    params: {
      exposure: 0.05,
      contrast: -0.08,
      saturation: -0.24,
      temperature: 0.34,
      grain: 0.52,
      vignette: 0.45,
      tintOverlayHex: '#d97706',
    },
  },

  // --- Color & Composable Optical Building Blocks ---
  {
    id: 'preset-silver-noir',
    name: 'Silver Gelatin B&W',
    shortDesc: 'High-contrast monochrome grade inspired by classic cinema stills.',
    category: 'color',
    tags: ['bw', 'noir', 'monochrome'],
    previewGradient: 'linear-gradient(135deg, #f8fafc 0%, #64748b 50%, #09090b 100%)',
    accentHex: '#cbd5e1',
    defaultIntensity: 100,
    defaultBlendMode: 'normal',
    params: {
      saturation: -1.0,
      contrast: 0.32,
      vignette: 0.32,
      grain: 0.18,
    },
  },
  {
    id: 'preset-bleach-bypass',
    name: 'Bleach Bypass 3D LUT',
    shortDesc: 'Gritty desaturated silver-retention look for action & drama.',
    category: 'color',
    tags: ['lut', 'gritty', 'drama'],
    previewGradient: 'linear-gradient(135deg, #475569 0%, #94a3b8 50%, #0f172a 100%)',
    accentHex: '#94a3b8',
    defaultIntensity: 85,
    defaultBlendMode: 'normal',
    params: {
      builtInLutStyle: 'bleach-bypass',
      sharpen: 0.35,
    },
  },
  {
    id: 'preset-lens-vignette',
    name: 'Soft Lens Vignette',
    shortDesc: 'Composable edge darkening layer to focus attention on subjects.',
    category: 'color',
    tags: ['vignette', 'composable', 'stack'],
    previewGradient: 'radial-gradient(circle, #334155 15%, #020617 95%)',
    accentHex: '#64748b',
    defaultIntensity: 60,
    defaultBlendMode: 'multiply',
    params: {
      vignette: 0.65,
    },
  },
  {
    id: 'preset-film-grain',
    name: '35mm Organic Film Grain',
    shortDesc: 'Composable analog texture layer — stack above any LUT.',
    category: 'color',
    tags: ['grain', 'texture', 'film', 'stack'],
    previewGradient: 'linear-gradient(135deg, #27272a 0%, #52525b 50%, #18181b 100%)',
    accentHex: '#a1a1aa',
    defaultIntensity: 45,
    defaultBlendMode: 'overlay',
    params: {
      grain: 0.72,
    },
  },
  {
    id: 'preset-clarity-sharpen',
    name: 'Clarity & Micro-Sharpen',
    shortDesc: 'Composable crispness boost for soft handheld or mobile clips.',
    category: 'color',
    tags: ['sharpen', 'clarity', 'detail'],
    previewGradient: 'linear-gradient(135deg, #1d4ed8 0%, #38bdf8 50%, #e0f2fe 100%)',
    accentHex: '#38bdf8',
    defaultIntensity: 65,
    defaultBlendMode: 'normal',
    params: {
      sharpen: 0.78,
      contrast: 0.08,
    },
  },

  // --- Motion Presets ---
  {
    id: 'preset-motion-ease-zoom',
    name: 'Smooth Ease-In Zoom',
    shortDesc: 'Subtle ease-in-out push from 100% to 112% for talking heads.',
    category: 'motion',
    tags: ['zoom', 'ease', 'motion'],
    previewGradient: 'linear-gradient(135deg, #2563eb 0%, #4f46e5 100%)',
    accentHex: '#60a5fa',
    defaultIntensity: 80,
    defaultBlendMode: 'normal',
    params: {
      motionPattern: 'ease-zoom-in',
      motionStrength: 0.8,
    },
  },
  {
    id: 'preset-motion-cut-punch',
    name: 'Cut Zoom + Motion Blur',
    shortDesc: 'One-click opening velocity zoom punch with directional blur.',
    category: 'motion',
    tags: ['punch', 'blur', 'social', 'capcut'],
    previewGradient: 'linear-gradient(135deg, #f97316 0%, #db2777 100%)',
    accentHex: '#f97316',
    defaultIntensity: 85,
    defaultBlendMode: 'normal',
    params: {
      motionPattern: 'cut-punch',
      motionStrength: 0.85,
      motionBlur: 0.55,
    },
  },
  {
    id: 'preset-motion-handheld',
    name: 'Organic Handheld Float',
    shortDesc: 'Gentle documentary breathing motion for static tripod shots.',
    category: 'motion',
    tags: ['float', 'handheld', 'organic'],
    previewGradient: 'linear-gradient(135deg, #0d9488 0%, #2563eb 100%)',
    accentHex: '#2dd4bf',
    defaultIntensity: 65,
    defaultBlendMode: 'normal',
    params: {
      motionPattern: 'handheld-float',
      motionStrength: 0.6,
    },
  },
  {
    id: 'preset-motion-social-pop',
    name: 'Elastic Bounce Pop-In',
    shortDesc: 'Snappy overshoot scale-in curve ideal for B-roll & product cards.',
    category: 'motion',
    tags: ['bounce', 'pop', 'reels'],
    previewGradient: 'linear-gradient(135deg, #8b5cf6 0%, #ec4899 100%)',
    accentHex: '#c084fc',
    defaultIntensity: 80,
    defaultBlendMode: 'normal',
    params: {
      motionPattern: 'social-pop',
      motionStrength: 0.85,
      motionBlur: 0.25,
    },
  },

  // --- Text & Caption Presets ---
  {
    id: 'preset-text-kinetic-pop',
    name: 'Kinetic Social Pop',
    shortDesc: 'High-impact bold captions with snappy entrance bounce.',
    category: 'text',
    tags: ['captions', 'tiktok', 'kinetic'],
    previewGradient: 'linear-gradient(135deg, #facc15 0%, #f97316 100%)',
    accentHex: '#facc15',
    defaultIntensity: 100,
    defaultBlendMode: 'normal',
    params: {
      textAnimation: 'kinetic-pop',
      textFontSize: 48,
      textColor: '#fef08a',
      textBgColor: 'rgba(10, 12, 18, 0.82)',
      textPositionY: 0.8,
    },
  },
  {
    id: 'preset-text-doc-lower',
    name: 'Clean Documentary Lower-3rd',
    shortDesc: 'Crisp studio subtitle bar with subtle slide-up reveal.',
    category: 'text',
    tags: ['lower-third', 'clean', 'premiere'],
    previewGradient: 'linear-gradient(135deg, #1e293b 0%, #3b82f6 100%)',
    accentHex: '#60a5fa',
    defaultIntensity: 100,
    defaultBlendMode: 'normal',
    params: {
      textAnimation: 'slide-up',
      textFontSize: 38,
      textColor: '#ffffff',
      textBgColor: 'rgba(15, 23, 42, 0.78)',
      textPositionY: 0.85,
    },
  },
  {
    id: 'preset-text-cinema-title',
    name: 'Cinema Center Title',
    shortDesc: 'Minimal translucent film title with gentle fade-in.',
    category: 'text',
    tags: ['title', 'cinema', 'minimal'],
    previewGradient: 'linear-gradient(135deg, #09090b 0%, #3f3f46 100%)',
    accentHex: '#e4e4e7',
    defaultIntensity: 100,
    defaultBlendMode: 'normal',
    params: {
      textAnimation: 'cinema-fade',
      textFontSize: 54,
      textColor: '#f8fafc',
      textBgColor: 'rgba(0, 0, 0, 0.34)',
      textPositionY: 0.5,
    },
  },
  {
    id: 'preset-text-karaoke',
    name: 'Bold Creator Highlight',
    shortDesc: 'High-contrast creator caption pill built for vertical mobile viewing.',
    category: 'text',
    tags: ['shorts', 'highlight', 'bold'],
    previewGradient: 'linear-gradient(135deg, #2563eb 0%, #06b6d4 100%)',
    accentHex: '#38bdf8',
    defaultIntensity: 100,
    defaultBlendMode: 'normal',
    params: {
      textAnimation: 'karaoke-highlight',
      textFontSize: 46,
      textColor: '#ffffff',
      textBgColor: 'rgba(37, 99, 235, 0.88)',
      textPositionY: 0.76,
    },
  },

  // --- Audio Presets ---
  {
    id: 'preset-audio-voice-clarity',
    name: 'Broadcast Voice Clarity',
    shortDesc: '80Hz rumble cut, +3.5dB vocal presence & smooth 3:1 compression.',
    category: 'audio',
    tags: ['voice', 'dialogue', 'eq'],
    previewGradient: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
    accentHex: '#34d399',
    defaultIntensity: 100,
    defaultBlendMode: 'normal',
    params: {
      audioHighPassHz: 85,
      audioEqLowDb: -2,
      audioEqMidDb: 3.5,
      audioEqHighDb: 2.0,
      audioCompressorThresholdDb: -20,
      audioCompressorRatio: 3.2,
      audioNoiseReduction: 0.4,
    },
  },
  {
    id: 'preset-audio-warm-podcast',
    name: 'Warm Studio Podcast',
    shortDesc: 'Rich low-mid warmth, gentle de-essing & automatic music ducking.',
    category: 'audio',
    tags: ['podcast', 'warm', 'ducking'],
    previewGradient: 'linear-gradient(135deg, #6366f1 0%, #3b82f6 100%)',
    accentHex: '#818cf8',
    defaultIntensity: 100,
    defaultBlendMode: 'normal',
    params: {
      audioHighPassHz: 65,
      audioEqLowDb: 2.5,
      audioEqMidDb: 1.5,
      audioEqHighDb: -0.5,
      audioCompressorThresholdDb: -22,
      audioCompressorRatio: 4.0,
      audioAutoDuck: true,
    },
  },
  {
    id: 'preset-audio-subtle-reverb',
    name: 'Subtle Studio Room Air',
    shortDesc: 'Adds airy high-shelf sheen and natural room ambience depth.',
    category: 'audio',
    tags: ['reverb', 'air', 'ambience'],
    previewGradient: 'linear-gradient(135deg, #0ea5e9 0%, #6366f1 100%)',
    accentHex: '#38bdf8',
    defaultIntensity: 65,
    defaultBlendMode: 'normal',
    params: {
      audioEqHighDb: 3.0,
      audioReverbMix: 0.28,
    },
  },
  {
    id: 'preset-audio-music-duck',
    name: 'Background Music Auto-Duck',
    shortDesc: 'Carves vocal midrange (-3dB) and ducks cleanly under speech.',
    category: 'audio',
    tags: ['music', 'ducking', 'fade'],
    previewGradient: 'linear-gradient(135deg, #f59e0b 0%, #ef4444 100%)',
    accentHex: '#fbbf24',
    defaultIntensity: 100,
    defaultBlendMode: 'normal',
    params: {
      audioEqMidDb: -3.0,
      audioCompressorThresholdDb: -16,
      audioCompressorRatio: 2.5,
      audioAutoDuck: true,
    },
  },
  {
    id: 'preset-audio-voice-level-denoise',
    name: 'Voice Level + De-Noise + Duck',
    shortDesc: 'One-click dialogue cleanup: 90Hz rumble cut, de-noise, broadcast leveling & auto-duck.',
    category: 'audio',
    tags: ['denoise', 'leveling', 'voice', 'cleanup', 'ducking'],
    previewGradient: 'linear-gradient(135deg, #059669 0%, #0ea5e9 100%)',
    accentHex: '#10b981',
    defaultIntensity: 100,
    defaultBlendMode: 'normal',
    params: {
      audioHighPassHz: 90,
      audioEqLowDb: -1.5,
      audioEqMidDb: 2.8,
      audioEqHighDb: 1.5,
      audioCompressorThresholdDb: -24,
      audioCompressorRatio: 4.2,
      audioNoiseReduction: 0.72,
      audioAutoDuck: true,
    },
  },
];

// ============================================================================
// Familiar Keyboard Shortcut Profiles (Default, Premiere Pro, DaVinci, CapCut)
// ============================================================================

export const SHORTCUT_PROFILES: Record<ShortcutProfileId, ShortcutProfile> = {
  default: {
    id: 'default',
    name: 'NTK CutStudio Default',
    description: 'Balanced hybrid NLE shortcuts across Simple and Pro modes.',
    bindings: {
      selectTool: 'V',
      bladeTool: 'B',
      rippleTool: 'T',
      rollTool: 'R',
      slipTool: 'Y',
      slideTool: 'U',
      rateTool: 'X',
      razorAll: 'Shift+B',
      addMarker: 'M',
      playPause: 'Space',
      copyAttributes: 'Alt+C',
      pasteAttributes: 'Alt+V',
      applyDefaultTransition: 'Shift+D',
    },
  },
  premiere: {
    id: 'premiere',
    name: 'Adobe Premiere Pro',
    description: 'C for Razor/Blade, V Select, B Ripple, N Roll, R Rate Stretch, Ctrl/Cmd+D Dissolve.',
    bindings: {
      selectTool: 'V',
      bladeTool: 'C',
      rippleTool: 'B',
      rollTool: 'N',
      slipTool: 'Y',
      slideTool: 'U',
      rateTool: 'R',
      razorAll: 'Shift+C',
      addMarker: 'M',
      playPause: 'Space',
      copyAttributes: 'Alt+C',
      pasteAttributes: 'Alt+V',
      applyDefaultTransition: 'Shift+D',
    },
  },
  davinci: {
    id: 'davinci',
    name: 'DaVinci Resolve',
    description: 'A Selection, B Blade, T Trim/Ripple, M Marker, Alt+V Paste Attributes.',
    bindings: {
      selectTool: 'A',
      bladeTool: 'B',
      rippleTool: 'T',
      rollTool: 'R',
      slipTool: 'Y',
      slideTool: 'U',
      rateTool: 'X',
      razorAll: 'Shift+B',
      addMarker: 'M',
      playPause: 'Space',
      copyAttributes: 'Alt+C',
      pasteAttributes: 'Alt+V',
      applyDefaultTransition: 'Shift+D',
    },
  },
  capcut: {
    id: 'capcut',
    name: 'CapCut Desktop',
    description: 'A Select, B Split/Blade, Shift+B Split All, M Marker, Alt+C/V Attributes.',
    bindings: {
      selectTool: 'A',
      bladeTool: 'B',
      rippleTool: 'T',
      rollTool: 'R',
      slipTool: 'Y',
      slideTool: 'U',
      rateTool: 'X',
      razorAll: 'Shift+B',
      addMarker: 'M',
      playPause: 'Space',
      copyAttributes: 'Alt+C',
      pasteAttributes: 'Alt+V',
      applyDefaultTransition: 'Shift+D',
    },
  },
};

// Cached built-in 3D LUT instances (pure, deterministic, zero-DOM)
const BUILT_IN_LUT_CACHE: Partial<Record<string, CubeLutData>> = {};

export function getBuiltInLut(
  style: 'teal-orange' | 'kodak-2383' | 'fuji-eterna' | 'bleach-bypass'
): CubeLutData {
  if (!BUILT_IN_LUT_CACHE[style]) {
    BUILT_IN_LUT_CACHE[style] = buildBuiltIn3dLut(style);
  }
  return BUILT_IN_LUT_CACHE[style]!;
}

// ============================================================================
// Composable Multi-Preset Stack Evaluation Engine (Pure, Deterministic)
// ============================================================================

export interface EvaluatedPresetStackOutput {
  // Cumulative visual deltas & optical overlays
  exposureDelta: number;
  contrastMult: number;
  saturationMult: number;
  temperatureDelta: number;
  glowDelta: number;
  vignette: number;
  grain: number;
  sharpen: number;
  rgbSplit: number;
  motionBlur: number;
  tintOverlay: { hex: string; blendMode: PresetBlendMode; opacity: number } | null;
  activeLut: { lut: CubeLutData; intensity: number } | null;

  // Procedural motion offsets evaluated at localFrame
  motionScaleMult: number;
  motionPosXDelta: number;
  motionPosYDelta: number;
  motionRotDelta: number;

  // Text / Caption preset overrides (last enabled text preset wins cleanly)
  textAnimation: PresetEffectParams['textAnimation'];
  textOverride: {
    fontSize?: number;
    color?: string;
    backgroundColor?: string;
    positionY?: number;
  } | null;

  // Cumulative audio DSP deltas
  audioEqLowDelta: number;
  audioEqMidDelta: number;
  audioEqHighDelta: number;
  audioHighPassHz: number | null;
  audioCompressorThresholdDb: number | null;
  audioCompressorRatio: number | null;
  audioNoiseReductionDelta: number;
  audioReverbMix: number;
  audioAutoDuckOverride: boolean | null;
}

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function easeInOutQuad(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 2 * c * c : 1 - Math.pow(-2 * c + 2, 2) / 2;
}

function evalPresetEasing(
  t: number,
  easing: PresetKeyframe['easing'],
  handles: [number, number, number, number] = [0.25, 0.1, 0.25, 1]
): number {
  const c = Math.max(0, Math.min(1, t));
  switch (easing) {
    case 'linear':
      return c;
    case 'ease-in':
      return c * c * c;
    case 'ease-out':
      return 1 - Math.pow(1 - c, 3);
    case 'ease-in-out':
      return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
    case 'bezier': {
      const [, y1, , y2] = handles;
      const u = 1 - c;
      return 3 * u * u * c * y1 + 3 * u * c * c * y2 + c * c * c;
    }
  }
}

export function evaluatePresetKeyframedValue(
  baseValue: number,
  keyframes: PresetKeyframe[] | undefined,
  localFrame: number
): number {
  if (!keyframes || keyframes.length === 0) return baseValue;
  const sorted = [...keyframes].sort((a, b) => a.time.value - b.time.value);
  if (localFrame <= sorted[0].time.value) return sorted[0].value;
  if (localFrame >= sorted[sorted.length - 1].time.value) {
    return sorted[sorted.length - 1].value;
  }
  for (let i = 0; i < sorted.length - 1; i++) {
    const k0 = sorted[i];
    const k1 = sorted[i + 1];
    if (localFrame >= k0.time.value && localFrame <= k1.time.value) {
      const span = Math.max(1, k1.time.value - k0.time.value);
      const t = (localFrame - k0.time.value) / span;
      return k0.value + (k1.value - k0.value) * evalPresetEasing(t, k0.easing, k0.handles);
    }
  }
  return baseValue;
}

/**
 * Evaluate an ordered stack of PresetStackItems (Clip stack + optional Adjustment Layer stack).
 * Order matters: later LUT/text/blend layers override or layer cleanly on top of earlier ones,
 * and every item supports animated per-parameter Bezier keyframes (intensity, vignette, rgbSplit, etc.).
 */
export function evaluatePresetStack(
  stack: PresetStackItem[],
  localFrame: number,
  durationFrames: number
): EvaluatedPresetStackOutput {
  let exposureDelta = 0;
  let contrastMult = 1;
  let saturationMult = 1;
  let temperatureDelta = 0;
  let glowDelta = 0;
  let vignette = 0;
  let grain = 0;
  let sharpen = 0;
  let rgbSplit = 0;
  let motionBlur = 0;
  let tintOverlay: EvaluatedPresetStackOutput['tintOverlay'] = null;
  let activeLut: EvaluatedPresetStackOutput['activeLut'] = null;

  let motionScaleMult = 1;
  let motionPosXDelta = 0;
  let motionPosYDelta = 0;
  let motionRotDelta = 0;

  let textAnimation: PresetEffectParams['textAnimation'] = 'none';
  let textOverride: EvaluatedPresetStackOutput['textOverride'] = null;

  let audioEqLowDelta = 0;
  let audioEqMidDelta = 0;
  let audioEqHighDelta = 0;
  let audioHighPassHz: number | null = null;
  let audioCompressorThresholdDb: number | null = null;
  let audioCompressorRatio: number | null = null;
  let audioNoiseReductionDelta = 0;
  let audioReverbMix = 0;
  let audioAutoDuckOverride: boolean | null = null;

  const progress = durationFrames > 1 ? Math.max(0, Math.min(1, localFrame / durationFrames)) : 0;

  for (const item of stack) {
    if (!item.enabled) continue;
    const kfMap = item.keyframes;
    const animatedIntensity = evaluatePresetKeyframedValue(
      item.intensity,
      kfMap?.intensity,
      localFrame
    );
    const strength = Math.max(0, Math.min(1, animatedIntensity / 100));
    if (strength <= 0.001) continue;
    const p = item.params;

    const effNum = (key: keyof PresetEffectParams, fallback = 0): number => {
      const base = typeof p[key] === 'number' ? (p[key] as number) : fallback;
      const kfs = kfMap?.[String(key)];
      return kfs && kfs.length > 0 ? evaluatePresetKeyframedValue(base, kfs, localFrame) : base;
    };

    const exposureVal = effNum('exposure', 0);
    const contrastVal = effNum('contrast', 0);
    const saturationVal = effNum('saturation', 0);
    const temperatureVal = effNum('temperature', 0);
    const glowVal = effNum('glow', 0);
    const vignetteVal = effNum('vignette', 0);
    const grainVal = effNum('grain', 0);
    const sharpenVal = effNum('sharpen', 0);
    const rgbSplitVal = effNum('rgbSplit', 0);
    const motionBlurVal = effNum('motionBlur', 0);

    if (exposureVal) exposureDelta += exposureVal * strength;
    if (contrastVal) contrastMult *= Math.max(0.2, 1 + contrastVal * strength);
    if (saturationVal) saturationMult *= Math.max(0, 1 + saturationVal * strength);
    if (temperatureVal) temperatureDelta += temperatureVal * strength;
    if (glowVal) glowDelta += glowVal * strength;
    if (vignetteVal) vignette = Math.min(1, vignette + vignetteVal * strength);
    if (grainVal) grain = Math.min(1, grain + grainVal * strength);
    if (sharpenVal) sharpen = Math.min(1, sharpen + sharpenVal * strength);
    if (rgbSplitVal) rgbSplit = Math.min(1, rgbSplit + rgbSplitVal * strength);
    if (motionBlurVal) motionBlur = Math.min(1, motionBlur + motionBlurVal * strength);

    if (p.tintOverlayHex && item.blendMode !== 'normal') {
      tintOverlay = {
        hex: p.tintOverlayHex,
        blendMode: item.blendMode,
        opacity: Math.min(0.55, 0.34 * strength),
      };
    }

    if (item.customLut) {
      activeLut = { lut: item.customLut, intensity: strength };
    } else if (p.builtInLutStyle) {
      activeLut = { lut: getBuiltInLut(p.builtInLutStyle), intensity: strength };
    }

    // Procedural Motion Curves
    if (p.motionPattern && p.motionPattern !== 'none') {
      const mStr = (p.motionStrength ?? 0.8) * strength;
      if (p.motionPattern === 'ease-zoom-in') {
        motionScaleMult *= 1 + easeInOutQuad(progress) * 0.14 * mStr;
      } else if (p.motionPattern === 'cut-punch') {
        // Fast punch zoom over first 18% of clip then settle smoothly
        const punchT = Math.min(1, localFrame / Math.max(8, Math.min(18, durationFrames * 0.25)));
        const decay = 1 - easeOutCubic(punchT);
        motionScaleMult *= 1 + decay * 0.28 * mStr;
        motionBlur = Math.min(1, motionBlur + decay * 0.65 * mStr);
      } else if (p.motionPattern === 'handheld-float') {
        const wave = progress * Math.PI * 2;
        motionPosXDelta += Math.sin(wave) * 0.018 * mStr;
        motionPosYDelta += Math.cos(wave * 1.4) * 0.014 * mStr;
        motionRotDelta += Math.sin(wave * 0.8) * 1.1 * mStr;
        motionScaleMult *= 1 + 0.04 * mStr;
      } else if (p.motionPattern === 'social-pop') {
        const popT = Math.min(1, localFrame / Math.max(8, Math.min(14, durationFrames * 0.2)));
        const overshoot = popT < 1 ? 0.82 + easeOutCubic(popT) * 0.23 - Math.sin(popT * Math.PI) * 0.05 : 1;
        motionScaleMult *= 1 + (overshoot - 1) * mStr;
      }
    }

    // Text / Caption Styling
    if (p.textAnimation && p.textAnimation !== 'none') {
      textAnimation = p.textAnimation;
      textOverride = {
        fontSize: p.textFontSize,
        color: p.textColor,
        backgroundColor: p.textBgColor,
        positionY: p.textPositionY,
      };
    }

    // Audio DSP Presets
    if (p.audioEqLowDb) audioEqLowDelta += p.audioEqLowDb * strength;
    if (p.audioEqMidDb) audioEqMidDelta += p.audioEqMidDb * strength;
    if (p.audioEqHighDb) audioEqHighDelta += p.audioEqHighDb * strength;
    if (p.audioHighPassHz !== undefined) {
      audioHighPassHz = Math.max(audioHighPassHz ?? 0, Math.round(p.audioHighPassHz * strength));
    }
    if (p.audioCompressorThresholdDb !== undefined) {
      audioCompressorThresholdDb = p.audioCompressorThresholdDb;
    }
    if (p.audioCompressorRatio !== undefined) {
      audioCompressorRatio = Math.max(1, 1 + (p.audioCompressorRatio - 1) * strength);
    }
    if (p.audioNoiseReduction) {
      audioNoiseReductionDelta += p.audioNoiseReduction * strength;
    }
    if (p.audioReverbMix) {
      audioReverbMix = Math.min(1, audioReverbMix + p.audioReverbMix * strength);
    }
    if (p.audioAutoDuck !== undefined && strength >= 0.25) {
      audioAutoDuckOverride = p.audioAutoDuck;
    }
  }

  return {
    exposureDelta,
    contrastMult: Math.max(0.2, Math.min(2.6, contrastMult)),
    saturationMult: Math.max(0, Math.min(2.6, saturationMult)),
    temperatureDelta: Math.max(-1, Math.min(1, temperatureDelta)),
    glowDelta: Math.max(0, Math.min(1, glowDelta)),
    vignette,
    grain,
    sharpen,
    rgbSplit,
    motionBlur,
    tintOverlay,
    activeLut,
    motionScaleMult,
    motionPosXDelta,
    motionPosYDelta,
    motionRotDelta,
    textAnimation,
    textOverride,
    audioEqLowDelta,
    audioEqMidDelta,
    audioEqHighDelta,
    audioHighPassHz,
    audioCompressorThresholdDb,
    audioCompressorRatio,
    audioNoiseReductionDelta,
    audioReverbMix,
    audioAutoDuckOverride,
  };
}

// ============================================================================
// Preset Bundle Serialization & Safe Validation
// ============================================================================

export function createPresetStackItemFromDef(
  def: PresetDefinition,
  idSuffix: string
): PresetStackItem {
  return {
    id: `pstk-${def.id}-${idSuffix}`,
    presetId: def.id,
    name: def.name,
    category: def.category,
    enabled: true,
    intensity: def.defaultIntensity,
    blendMode: def.defaultBlendMode,
    params: { ...def.params },
    customLut: def.customLut,
  };
}

export function serializePresetBundle(
  presets: PresetDefinition[],
  bundleName: string,
  shortcutProfile?: ShortcutProfileId
): string {
  const manifest: PresetBundleManifest = {
    schema: 'ntkcutstudio.preset-bundle.v1',
    name: bundleName || 'NTK CutStudio Preset Pack',
    exportedAt: new Date().toISOString(),
    notes:
      'Open JSON preset bundle for NTK CutStudio. Import directly in Effects & Presets or convert external commercial presets into this open manifest format.',
    presets,
    shortcutProfile,
  };
  return JSON.stringify(manifest, null, 2);
}

export function parsePresetBundle(
  rawJson: string
): { ok: true; bundle: PresetBundleManifest } | { ok: false; error: string } {
  try {
    const parsed = JSON.parse(rawJson) as Partial<PresetBundleManifest>;
    if (!parsed || typeof parsed !== 'object') {
      return { ok: false, error: 'Preset file must contain a valid JSON object.' };
    }
    if (parsed.schema !== 'ntkcutstudio.preset-bundle.v1') {
      return {
        ok: false,
        error:
          'Unsupported preset format. Import an NTK CutStudio JSON bundle (schema: "ntkcutstudio.preset-bundle.v1") or a .cube 3D LUT file.',
      };
    }
    if (!Array.isArray(parsed.presets)) {
      return { ok: false, error: 'Preset bundle is missing a valid "presets" array.' };
    }
    const sanitized: PresetDefinition[] = parsed.presets
      .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
      .map((p) => ({
        id: p.id,
        name: p.name,
        shortDesc: p.shortDesc || 'Imported custom preset',
        category: p.category || 'custom',
        tags: Array.isArray(p.tags) ? p.tags : ['imported'],
        previewGradient:
          p.previewGradient || 'linear-gradient(135deg, #2563eb 0%, #8b5cf6 100%)',
        accentHex: p.accentHex || '#60a5fa',
        defaultIntensity:
          typeof p.defaultIntensity === 'number'
            ? Math.max(0, Math.min(100, p.defaultIntensity))
            : 100,
        defaultBlendMode: p.defaultBlendMode || 'normal',
        params: p.params && typeof p.params === 'object' ? p.params : {},
        isUserCustom: true,
        bundledStack: Array.isArray(p.bundledStack) ? p.bundledStack : undefined,
        customLut: p.customLut,
      }));

    if (sanitized.length === 0) {
      return { ok: false, error: 'Preset bundle contains no valid preset entries.' };
    }

    return {
      ok: true,
      bundle: {
        schema: 'ntkcutstudio.preset-bundle.v1',
        name: parsed.name || 'Imported Preset Bundle',
        exportedAt: parsed.exportedAt || new Date().toISOString(),
        presets: sanitized,
        shortcutProfile: parsed.shortcutProfile,
      },
    };
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON syntax in preset file: ${err instanceof Error ? err.message : 'parse error'}.`,
    };
  }
}
