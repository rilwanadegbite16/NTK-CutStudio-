/**
 * Deterministic studio footage synthesizer & real user media frame cache.
 * Renders rich animated coastal acoustic, suspension bridge interview, and golden hour B-roll
 * scenes at exact frame timestamps, and decodes imported user videos/images cleanly.
 */

import { MediaReference } from '../core/otioSchema';

const importedVideoElements = new Map<string, HTMLVideoElement>();
const importedImageElements = new Map<string, HTMLImageElement>();
const thumbnailCache = new Map<string, string>();
const scratchCanvasMap = new Map<string, HTMLCanvasElement>();
const mediaUpdateListeners = new Set<() => void>();

function notifyMediaUpdate(): void {
  for (const cb of mediaUpdateListeners) {
    try {
      cb();
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function subscribeImportedMediaUpdates(listener: () => void): () => void {
  mediaUpdateListeners.add(listener);
  return () => {
    mediaUpdateListeners.delete(listener);
  };
}

export function registerImportedVideo(mediaId: string, objectUrl: string): HTMLVideoElement {
  const existing = importedVideoElements.get(mediaId);
  if (existing) return existing;
  const video = document.createElement('video');
  video.src = objectUrl;
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  video.addEventListener('loadeddata', notifyMediaUpdate);
  video.addEventListener('seeked', notifyMediaUpdate);
  importedVideoElements.set(mediaId, video);
  return video;
}

export function registerImportedImage(mediaId: string, objectUrl: string): HTMLImageElement {
  const existing = importedImageElements.get(mediaId);
  if (existing) return existing;
  const img = new Image();
  img.addEventListener('load', notifyMediaUpdate);
  img.src = objectUrl;
  importedImageElements.set(mediaId, img);
  return img;
}

export function getImportedVideo(mediaId: string): HTMLVideoElement | undefined {
  return importedVideoElements.get(mediaId);
}

function getScratchCanvas(key: string, width: number, height: number): HTMLCanvasElement {
  let c = scratchCanvasMap.get(key);
  if (!c) {
    c = document.createElement('canvas');
    scratchCanvasMap.set(key, c);
  }
  if (c.width !== width || c.height !== height) {
    c.width = width;
    c.height = height;
  }
  return c;
}

/**
 * Draw a deterministic frame of a MediaReference onto a canvas and return it.
 * Supports real imported <video>/<img> media as well as built-in studio footage scenes.
 */
export function renderMediaFrameToCanvas(
  ref: MediaReference,
  sourceSeconds: number,
  width: number,
  height: number,
  useProxy = false
): HTMLCanvasElement {
  const scale = useProxy ? 0.5 : 1;
  const w = Math.max(160, Math.round(width * scale));
  const h = Math.max(90, Math.round(height * scale));
  const canvas = getScratchCanvas(`${ref.id}:${w}x${h}`, w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  // 1. Real user-imported video
  const video = importedVideoElements.get(ref.id);
  if (video && video.readyState >= 2) {
    if (Math.abs(video.currentTime - sourceSeconds) > 0.08 && !video.seeking) {
      try {
        video.currentTime = Math.max(0, Math.min(video.duration || sourceSeconds, sourceSeconds));
      } catch {
        // Ignore seek lock
      }
    }
    ctx.drawImage(video, 0, 0, w, h);
    return canvas;
  }

  // 2. Real user-imported image
  const img = importedImageElements.get(ref.id);
  if (img && img.complete && img.naturalWidth > 0) {
    const imgRatio = img.naturalWidth / img.naturalHeight;
    const canvasRatio = w / h;
    let dw = w, dh = h, dx = 0, dy = 0;
    if (imgRatio > canvasRatio) {
      dh = h;
      dw = h * imgRatio;
      dx = (w - dw) / 2;
    } else {
      dw = w;
      dh = w / imgRatio;
      dy = (h - dh) / 2;
    }
    ctx.drawImage(img, dx, dy, dw, dh);
    return canvas;
  }

  // 3. Built-in high-craft animated studio scenes matching the reference look
  const t = sourceSeconds;
  const scene = ref.syntheticScene || 'beach-guitar';
  drawStudioScene(ctx, scene, w, h, t);
  return canvas;
}

function drawStudioScene(
  ctx: CanvasRenderingContext2D,
  scene: NonNullable<MediaReference['syntheticScene']>,
  w: number,
  h: number,
  t: number
): void {
  ctx.save();
  if (scene === 'beach-guitar' || scene === 'acoustic-closeup' || scene === 'ocean-walk') {
    // Bright coastal overcast daylight matching Simple Mode reference
    const sky = ctx.createLinearGradient(0, 0, 0, h * 0.62);
    sky.addColorStop(0, '#cfd8df');
    sky.addColorStop(0.55, '#e2e6e9');
    sky.addColorStop(1, '#dce0e2');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h * 0.62);

    // Distant ocean water with gentle animated surf
    const sea = ctx.createLinearGradient(0, h * 0.52, 0, h * 0.72);
    sea.addColorStop(0, '#7c95a6');
    sea.addColorStop(0.5, '#9cb0bc');
    sea.addColorStop(1, '#c8c4bc');
    ctx.fillStyle = sea;
    ctx.fillRect(0, h * 0.52, w, h * 0.22);

    // Animated whitecap wave foam
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.lineWidth = Math.max(1.5, h * 0.005);
    for (let i = 0; i < 4; i++) {
      const y = h * (0.58 + i * 0.032) + Math.sin(t * 1.6 + i) * (h * 0.006);
      ctx.beginPath();
      for (let x = 0; x <= w; x += w / 24) {
        const wy = y + Math.sin(x * 0.015 + t * 2.1 + i * 1.7) * (h * 0.005);
        if (x === 0) ctx.moveTo(x, wy);
        else ctx.lineTo(x, wy);
      }
      ctx.stroke();
    }

    // Warm sandy beach foreground
    const sand = ctx.createLinearGradient(0, h * 0.68, 0, h);
    sand.addColorStop(0, '#c7b8a3');
    sand.addColorStop(0.5, '#b6a38a');
    sand.addColorStop(1, '#9d896f');
    ctx.fillStyle = sand;
    ctx.fillRect(0, h * 0.68, w, h * 0.32);

    // Guitarist subject silhouette + warm acoustic guitar body
    const sway = Math.sin(t * 1.4) * w * 0.006;
    const cx = scene === 'ocean-walk' ? w * 0.44 + Math.sin(t * 0.7) * w * 0.06 : w * 0.48 + sway;
    const scale = scene === 'acoustic-closeup' ? 1.25 : scene === 'ocean-walk' ? 0.85 : 1.0;

    ctx.save();
    ctx.translate(cx, h * 0.56);
    ctx.scale(scale, scale);

    // Dark overshirt torso
    ctx.fillStyle = '#1f232b';
    ctx.beginPath();
    ctx.roundRect(-w * 0.11, -h * 0.22, w * 0.22, h * 0.55, w * 0.04);
    ctx.fill();

    // Inner white tee
    ctx.fillStyle = '#eceef2';
    ctx.beginPath();
    ctx.roundRect(-w * 0.055, -h * 0.21, w * 0.11, h * 0.45, w * 0.02);
    ctx.fill();

    // Head & windswept hair
    ctx.fillStyle = '#d8b498';
    ctx.beginPath();
    ctx.ellipse(w * 0.01, -h * 0.31, w * 0.042, h * 0.088, 0.05, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#2d231d';
    ctx.beginPath();
    ctx.ellipse(w * 0.005, -h * 0.34, w * 0.052, h * 0.075, -0.1, Math.PI * 0.85, Math.PI * 2.25);
    ctx.fill();

    // Acoustic guitar body (warm spruce wood)
    const strumAngle = -0.12 + Math.sin(t * 5.2) * 0.015;
    ctx.save();
    ctx.rotate(strumAngle);
    const wood = ctx.createRadialGradient(-w * 0.02, h * 0.08, w * 0.01, -w * 0.01, h * 0.09, w * 0.15);
    wood.addColorStop(0, '#d89b5a');
    wood.addColorStop(0.65, '#b67335');
    wood.addColorStop(1, '#7c481c');
    ctx.fillStyle = wood;
    ctx.beginPath();
    ctx.ellipse(-w * 0.05, h * 0.11, w * 0.095, h * 0.15, 0, 0, Math.PI * 2);
    ctx.ellipse(w * 0.05, h * 0.08, w * 0.072, h * 0.12, 0, 0, Math.PI * 2);
    ctx.fill();

    // Soundhole
    ctx.fillStyle = '#23160d';
    ctx.beginPath();
    ctx.arc(w * 0.02, h * 0.085, w * 0.026, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#e7c391';
    ctx.lineWidth = Math.max(1, w * 0.003);
    ctx.stroke();

    // Guitar neck & headstock
    ctx.fillStyle = '#3f2818';
    ctx.fillRect(w * 0.09, h * 0.055, w * 0.22, h * 0.036);
    ctx.fillStyle = '#29190e';
    ctx.fillRect(w * 0.305, h * 0.045, w * 0.055, h * 0.056);

    // Subtle strings shimmer
    ctx.strokeStyle = 'rgba(245, 240, 230, 0.55)';
    ctx.lineWidth = 1;
    for (let s = 0; s < 4; s++) {
      const sy = h * (0.062 + s * 0.007);
      ctx.beginPath();
      ctx.moveTo(-w * 0.05, sy);
      ctx.lineTo(w * 0.31, sy);
      ctx.stroke();
    }
    ctx.restore();
    ctx.restore();
  } else if (scene === 'bridge-interview') {
    // Steel truss bridge interview matching Pro Mode reference
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#c6d1dc');
    sky.addColorStop(0.55, '#dde3e9');
    sky.addColorStop(1, '#7a7f86');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // Bridge walkway perspective
    ctx.fillStyle = '#6c727a';
    ctx.beginPath();
    ctx.moveTo(w * 0.15, h);
    ctx.lineTo(w * 0.44, h * 0.58);
    ctx.lineTo(w * 0.56, h * 0.58);
    ctx.lineTo(w * 0.85, h);
    ctx.closePath();
    ctx.fill();

    // Architectural steel truss girders
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = Math.max(3, w * 0.012);
    const parallax = Math.sin(t * 0.5) * w * 0.01;
    for (let i = 0; i < 6; i++) {
      const depth = i / 5;
      const lx = w * (0.04 + depth * 0.38) + parallax;
      const rx = w * (0.96 - depth * 0.38) + parallax;
      const topY = h * (0.02 + depth * 0.42);
      const botY = h * (0.98 - depth * 0.32);
      ctx.beginPath();
      ctx.moveTo(lx, topY);
      ctx.lineTo(lx, botY);
      ctx.moveTo(rx, topY);
      ctx.lineTo(rx, botY);
      ctx.moveTo(lx, topY);
      ctx.lineTo(rx, topY);
      ctx.stroke();
    }

    // Two interview subjects conversing on the bridge
    const bobA = Math.sin(t * 2.2) * h * 0.005;
    const bobB = Math.cos(t * 1.9) * h * 0.005;
    // Left speaker
    ctx.fillStyle = '#2d3748';
    ctx.beginPath();
    ctx.roundRect(w * 0.25, h * 0.46 + bobA, w * 0.16, h * 0.54, w * 0.03);
    ctx.fill();
    ctx.fillStyle = '#d9b59c';
    ctx.beginPath();
    ctx.ellipse(w * 0.33, h * 0.35 + bobA, w * 0.045, h * 0.095, 0, 0, Math.PI * 2);
    ctx.fill();
    // Right speaker
    ctx.fillStyle = '#1e2430';
    ctx.beginPath();
    ctx.roundRect(w * 0.58, h * 0.44 + bobB, w * 0.17, h * 0.56, w * 0.03);
    ctx.fill();
    ctx.fillStyle = '#cfa78b';
    ctx.beginPath();
    ctx.ellipse(w * 0.66, h * 0.33 + bobB, w * 0.046, h * 0.095, 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (scene === 'sunset-drone') {
    // Cinematic golden hour coastline aerial shot
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#1e2942');
    grad.addColorStop(0.35, '#8c4b4e');
    grad.addColorStop(0.62, '#e38c4f');
    grad.addColorStop(0.75, '#f6c373');
    grad.addColorStop(1, '#203247');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Sun reflection on horizon
    const sunX = w * 0.52 + Math.sin(t * 0.35) * w * 0.04;
    const sunY = h * 0.54;
    const sunGlow = ctx.createRadialGradient(sunX, sunY, w * 0.01, sunX, sunY, w * 0.24);
    sunGlow.addColorStop(0, 'rgba(255, 244, 200, 0.95)');
    sunGlow.addColorStop(0.35, 'rgba(246, 173, 85, 0.45)');
    sunGlow.addColorStop(1, 'rgba(246, 173, 85, 0)');
    ctx.fillStyle = sunGlow;
    ctx.fillRect(0, 0, w, h);

    // Dark headland silhouette
    ctx.fillStyle = '#182130';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.68);
    ctx.quadraticCurveTo(w * 0.28, h * 0.55, w * 0.46, h * 0.66);
    ctx.lineTo(w * 0.46, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fill();

    // Shimmering water highlights
    ctx.fillStyle = 'rgba(255, 224, 150, 0.45)';
    for (let i = 0; i < 16; i++) {
      const y = h * (0.64 + i * 0.022);
      const span = w * (0.14 - i * 0.005) * (0.75 + 0.25 * Math.sin(t * 3 + i));
      ctx.fillRect(sunX - span / 2, y, span, Math.max(1.5, h * 0.005));
    }
  } else if (scene === 'broll-city' || scene === 'cafe-reel') {
    // Moody teal-amber B-roll with animated cinematic bokeh lights
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, '#162436');
    bg.addColorStop(0.5, '#25394d');
    bg.addColorStop(1, '#3b2b27');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const colors = [
      'rgba(250, 198, 102, 0.42)',
      'rgba(96, 165, 250, 0.35)',
      'rgba(248, 113, 113, 0.28)',
      'rgba(52, 211, 153, 0.26)',
    ];
    for (let i = 0; i < 14; i++) {
      const bx = ((i * 197 + t * 22 * ((i % 3) + 1)) % (w + 120)) - 60;
      const by = h * (0.15 + ((i * 73) % 70) / 100) + Math.sin(t + i) * 8;
      const br = w * (0.025 + (i % 4) * 0.014);
      ctx.fillStyle = colors[i % colors.length];
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fill();
    }
    // Architectural horizon silhouette
    ctx.fillStyle = 'rgba(15, 19, 28, 0.72)';
    for (let b = 0; b < 9; b++) {
      const bw = w / 8;
      const bh = h * (0.22 + ((b * 37) % 30) / 100);
      ctx.fillRect(b * (w / 9), h - bh, bw * 0.86, bh);
    }
  } else {
    // Studio Audio / Waveform card
    ctx.fillStyle = '#181c24';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#3b82f6';
    ctx.lineWidth = Math.max(2, h * 0.012);
    ctx.beginPath();
    for (let x = 0; x <= w; x += 6) {
      const amp = Math.sin(x * 0.03 + t * 6) * Math.cos(x * 0.012 - t * 2) * h * 0.28;
      const y = h / 2 + amp;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Subtle film grain vignette
  const vig = ctx.createRadialGradient(w / 2, h / 2, w * 0.28, w / 2, h / 2, w * 0.72);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,0.28)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

/** Generate and memoize a crisp data URL thumbnail for any MediaReference. */
export function getMediaThumbnailDataUrl(ref: MediaReference): string {
  const key = `${ref.id}:${ref.target_url}`;
  const cached = thumbnailCache.get(key);
  if (cached) return cached;

  const canvas = renderMediaFrameToCanvas(ref, 2.2, 240, 135, false);
  try {
    const url = canvas.toDataURL('image/jpeg', 0.82);
    thumbnailCache.set(key, url);
    return url;
  } catch {
    return '';
  }
}
