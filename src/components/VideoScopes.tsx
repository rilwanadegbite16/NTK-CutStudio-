import React, { useEffect, useRef, useState } from 'react';

interface VideoScopesProps {
  pixels: Uint8ClampedArray | null;
}

/**
 * Live Pro Broadcast Video Scopes matching reference 2:
 * - Top: Switchable RGB Parade / Luma Waveform (0..100 IRE, Rec.709)
 * - Bottom: Cb/Cr Vectorscope with amber broadcast graticule
 */
export const VideoScopes: React.FC<VideoScopesProps> = ({ pixels }) => {
  const [scopeMode, setScopeMode] = useState<'parade' | 'luma'>('parade');
  const paradeRef = useRef<HTMLCanvasElement | null>(null);
  const vectorRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const paradeCanvas = paradeRef.current;
    const vectorCanvas = vectorRef.current;
    if (!paradeCanvas || !vectorCanvas) return;

    const pCtx = paradeCanvas.getContext('2d');
    const vCtx = vectorCanvas.getContext('2d');
    if (!pCtx || !vCtx) return;

    const pw = paradeCanvas.width;
    const ph = paradeCanvas.height;

    // --- 1. RGB Parade OR Luma Waveform (0..100 IRE) ---
    pCtx.fillStyle = '#08090c';
    pCtx.fillRect(0, 0, pw, ph);

    // IRE graticule lines
    pCtx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    pCtx.lineWidth = 1;
    pCtx.font = '9px "JetBrains Mono", monospace';
    pCtx.fillStyle = '#7b8599';
    for (let ire = 0; ire <= 100; ire += 20) {
      const y = ph - 8 - (ire / 100) * (ph - 16);
      pCtx.beginPath();
      pCtx.moveTo(22, y);
      pCtx.lineTo(pw - 4, y);
      pCtx.stroke();
      pCtx.fillText(String(ire), 2, y + 3);
    }

    if (pixels && pixels.length >= 120 * 68 * 4) {
      const sw = 120;
      const sh = 68;
      const plotW = pw - 28;

      if (scopeMode === 'parade') {
        const thirdW = plotW / 3;
        const drawChannel = (chOffset: number, xOrigin: number, color: string) => {
          pCtx.fillStyle = color;
          for (let x = 0; x < sw; x += 2) {
            const px = xOrigin + (x / sw) * (thirdW - 3);
            for (let y = 0; y < sh; y += 2) {
              const idx = (y * sw + x) * 4;
              const val = pixels[idx + chOffset] / 255;
              const py = ph - 8 - val * (ph - 16);
              pCtx.fillRect(px, py, 1.5, 1.5);
            }
          }
        };

        drawChannel(0, 24, 'rgba(248, 113, 113, 0.42)');
        drawChannel(1, 24 + thirdW, 'rgba(74, 222, 128, 0.42)');
        drawChannel(2, 24 + thirdW * 2, 'rgba(96, 165, 250, 0.45)');
      } else {
        // Rec.709 Luma Waveform (Y = 0.2126 R + 0.7152 G + 0.0722 B)
        pCtx.fillStyle = 'rgba(226, 232, 240, 0.36)';
        for (let x = 0; x < sw; x += 1) {
          const px = 24 + (x / sw) * plotW;
          for (let y = 0; y < sh; y += 2) {
            const idx = (y * sw + x) * 4;
            const yLuma =
              (0.2126 * pixels[idx] + 0.7152 * pixels[idx + 1] + 0.0722 * pixels[idx + 2]) / 255;
            const py = ph - 8 - yLuma * (ph - 16);
            pCtx.fillRect(px, py, 1.5, 1.5);
          }
        }
      }
    }

    // --- 2. Vectorscope ---
    const vw = vectorCanvas.width;
    const vh = vectorCanvas.height;
    const cx = vw / 2;
    const cy = vh / 2;
    const radius = Math.min(vw, vh) * 0.42;

    vCtx.fillStyle = '#08090c';
    vCtx.fillRect(0, 0, vw, vh);

    // Broadcast amber graticule circles & crosshairs
    vCtx.strokeStyle = 'rgba(217, 152, 65, 0.35)';
    vCtx.lineWidth = 1;
    for (const rMul of [0.35, 0.7, 1]) {
      vCtx.beginPath();
      vCtx.arc(cx, cy, radius * rMul, 0, Math.PI * 2);
      vCtx.stroke();
    }
    vCtx.beginPath();
    vCtx.moveTo(cx - radius, cy);
    vCtx.lineTo(cx + radius, cy);
    vCtx.moveTo(cx, cy - radius);
    vCtx.lineTo(cx, cy + radius);
    vCtx.stroke();

    // Skin-tone I-line axis
    vCtx.strokeStyle = 'rgba(234, 179, 8, 0.5)';
    vCtx.beginPath();
    vCtx.moveTo(cx, cy);
    vCtx.lineTo(cx - radius * 0.52, cy - radius * 0.82);
    vCtx.stroke();

    // Color target labels
    vCtx.font = '8px "JetBrains Mono", monospace';
    vCtx.fillStyle = 'rgba(217, 152, 65, 0.78)';
    vCtx.fillText('R', cx - radius * 0.25, cy - radius * 0.82);
    vCtx.fillText('Mg', cx + radius * 0.45, cy - radius * 0.7);
    vCtx.fillText('B', cx + radius * 0.76, cy + radius * 0.2);
    vCtx.fillText('Cy', cx + radius * 0.2, cy + radius * 0.85);
    vCtx.fillText('G', cx - radius * 0.65, cy + radius * 0.65);
    vCtx.fillText('Yl', cx - radius * 0.88, cy - radius * 0.12);

    if (pixels && pixels.length >= 120 * 68 * 4) {
      for (let i = 0; i < pixels.length; i += 16) {
        const r = pixels[i] / 255;
        const g = pixels[i + 1] / 255;
        const b = pixels[i + 2] / 255;
        // Rec.709 Cb / Cr
        const cb = -0.1146 * r - 0.3854 * g + 0.5 * b;
        const cr = 0.5 * r - 0.4542 * g - 0.0458 * b;
        const vx = cx + cb * radius * 2.1;
        const vy = cy - cr * radius * 2.1;
        vCtx.fillStyle = `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, 0.55)`;
        vCtx.fillRect(vx, vy, 1.5, 1.5);
      }
    }
  }, [pixels, scopeMode]);

  return (
    <div className="flex flex-col h-full bg-[#0e1015] border-r border-[#272c38] select-none">
      <div className="px-2 py-1 border-b border-[#252a36] bg-[#181b22] flex items-center justify-between gap-1">
        <span className="text-[11px] font-semibold text-[#d2d7e3] truncate">Video Scopes</span>
        <div className="flex items-center rounded bg-[#101319] border border-[#2a303e] p-0.5 text-[9px] font-medium">
          <button
            type="button"
            onClick={() => setScopeMode('parade')}
            aria-pressed={scopeMode === 'parade'}
            className={`px-1.5 py-0.5 rounded transition-colors ${
              scopeMode === 'parade' ? 'bg-[#3563a8] text-white' : 'text-[#8993a8] hover:text-white'
            }`}
          >
            Parade
          </button>
          <button
            type="button"
            onClick={() => setScopeMode('luma')}
            aria-pressed={scopeMode === 'luma'}
            className={`px-1.5 py-0.5 rounded transition-colors ${
              scopeMode === 'luma' ? 'bg-[#3563a8] text-white' : 'text-[#8993a8] hover:text-white'
            }`}
          >
            Luma
          </button>
        </div>
      </div>
      <div className="flex-1 flex flex-col gap-1.5 p-1.5 min-h-0 overflow-hidden">
        <div className="flex-1 min-h-0 rounded border border-[#222631] overflow-hidden bg-[#08090c]">
          <canvas
            ref={paradeRef}
            width={240}
            height={128}
            data-testid={scopeMode === 'parade' ? 'scope-rgb-parade' : 'scope-luma-waveform'}
            className="w-full h-full block"
          />
        </div>
        <div className="flex-1 min-h-0 rounded border border-[#222631] overflow-hidden bg-[#08090c]">
          <canvas
            ref={vectorRef}
            width={240}
            height={140}
            data-testid="scope-vectorscope"
            className="w-full h-full block"
          />
        </div>
      </div>
    </div>
  );
};
