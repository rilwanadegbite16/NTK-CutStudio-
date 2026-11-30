import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Cpu, Download, Film, ShieldCheck, X } from 'lucide-react';
import { ExportOptions, ExportProgress, ExportResolvedFormat } from '../core/adapters';
import { ResolvedExportPlan } from '../core/codecNegotiation';
import { OtioTimeline, getTimelineDuration } from '../core/otioSchema';
import { toTimecode } from '../core/rationalTime';
import { mediaExporter, probeBrowserExportPlan } from '../engine/mediaExporter';

interface ExportModalProps {
  timeline: OtioTimeline;
  onClose: () => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({ timeline, onClose }) => {
  const settings = timeline.metadata['cutcraft.settings'];
  const duration = getTimelineDuration(timeline);

  const [container, setContainer] = useState<'webm' | 'mp4'>('mp4');
  const [resolution, setResolution] = useState<'720p' | '1080p'>('1080p');
  const [bitrateMbps, setBitrateMbps] = useState<number>(8);
  const [probedPlan, setProbedPlan] = useState<ResolvedExportPlan | null>(null);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const downloadUrlRef = useRef<string | null>(null);

  const getDimensions = () => {
    const baseLong = resolution === '1080p' ? 1920 : 1280;
    const baseShort = resolution === '1080p' ? 1080 : 720;
    if (settings.aspectRatio === '9:16') return { width: baseShort, height: baseLong };
    if (settings.aspectRatio === '1:1') return { width: baseShort, height: baseShort };
    return { width: baseLong, height: baseShort };
  };

  const dims = getDimensions();

  // Revoke any object URL on unmount so exported blobs never leak browser RAM
  useEffect(() => {
    downloadUrlRef.current = downloadUrl;
  }, [downloadUrl]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (downloadUrlRef.current) {
        URL.revokeObjectURL(downloadUrlRef.current);
      }
    };
  }, []);

  // Proactively probe WebCodecs VideoEncoder + AudioEncoder capabilities for current settings
  useEffect(() => {
    let cancelled = false;
    void probeBrowserExportPlan(
      container,
      dims.width,
      dims.height,
      settings.fps,
      bitrateMbps * 1_000_000,
      !settings.masterMuted,
      192_000
    ).then((plan) => {
      if (!cancelled) setProbedPlan(plan);
    });
    return () => {
      cancelled = true;
    };
  }, [container, dims.width, dims.height, settings.fps, bitrateMbps, settings.masterMuted]);

  const handleStartExport = async () => {
    if (downloadUrl) {
      URL.revokeObjectURL(downloadUrl);
      setDownloadUrl(null);
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setIsExporting(true);

    const opts: ExportOptions = {
      container,
      videoCodec: container === 'mp4' ? 'avc1.42001f' : 'vp8',
      width: dims.width,
      height: dims.height,
      fps: settings.fps,
      videoBitrateBps: bitrateMbps * 1_000_000,
      audioBitrateBps: 192_000,
      forceFullResolutionSources: true,
    };

    try {
      const blob = await mediaExporter.exportTimeline(
        timeline,
        opts,
        (p) => setProgress(p),
        controller.signal
      );
      const url = URL.createObjectURL(blob);
      setDownloadUrl(url);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setProgress({
          phase: 'error',
          currentFrame: 0,
          totalFrames: duration.value,
          percent: 0,
          encodedBytes: 0,
          message: err instanceof Error ? err.message : 'Export failed.',
        });
      }
    } finally {
      setIsExporting(false);
      abortRef.current = null;
    }
  };

  const handleCancel = () => {
    if (abortRef.current) {
      abortRef.current.abort();
    } else {
      onClose();
    }
  };

  const activeFormat: ExportResolvedFormat | null =
    progress?.resolvedFormat ||
    (probedPlan
      ? {
          requestedContainer: probedPlan.requestedContainer,
          resolvedContainer: probedPlan.resolvedContainer,
          videoCodecLabel: probedPlan.videoCodecLabel,
          audioCodecLabel: probedPlan.audioCodecLabel,
          muxerEngine: probedPlan.muxerEngine,
          fileExtension: probedPlan.fileExtension,
          fallbackOccurred: probedPlan.fallbackOccurred,
          fallbackReason: probedPlan.fallbackReason,
        }
      : null);

  const effectiveExtension = activeFormat?.fileExtension || container;
  const safeFileName = `${timeline.name.replace(/[^a-zA-Z0-9_-]/g, '_')}.${effectiveExtension}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
        className="w-full max-w-md rounded-xl border border-[#2e3444] bg-[#171a21] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#262c3a]">
          <div className="flex items-center gap-2">
            <Film className="w-4 h-4 text-blue-400" />
            <h2 id="export-modal-title" className="text-sm font-semibold text-white">
              Export Master Video
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              abortRef.current?.abort();
              onClose();
            }}
            aria-label="Close export modal"
            className="rounded-md p-1 text-[#8f99ad] hover:bg-[#252b38] hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex items-center justify-between text-xs text-[#9ea7ba] border-b border-[#232836] pb-3">
            <span className="truncate pr-2">{timeline.name}</span>
            <span className="font-mono-tabular shrink-0">
              {dims.width}×{dims.height} · {settings.fps}fps · {toTimecode(duration, true)}
            </span>
          </div>

          {/* Container & Resolution */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-[#a8b1c4] mb-1.5">
                Format Container
              </label>
              <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#111319] border border-[#262b38]">
                {(['mp4', 'webm'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    disabled={isExporting}
                    onClick={() => setContainer(fmt)}
                    className={`py-1.5 rounded text-xs font-semibold uppercase transition-colors ${
                      container === fmt
                        ? 'bg-blue-600 text-white'
                        : 'text-[#8e97ab] hover:text-white'
                    }`}
                  >
                    {fmt}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#a8b1c4] mb-1.5">
                Resolution
              </label>
              <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#111319] border border-[#262b38]">
                {(['720p', '1080p'] as const).map((res) => (
                  <button
                    key={res}
                    type="button"
                    disabled={isExporting}
                    onClick={() => setResolution(res)}
                    className={`py-1.5 rounded text-xs font-semibold transition-colors ${
                      resolution === res
                        ? 'bg-blue-600 text-white'
                        : 'text-[#8e97ab] hover:text-white'
                    }`}
                  >
                    {res}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Bitrate */}
          <div>
            <div className="flex items-center justify-between text-[11px] mb-1">
              <span className="text-[#a8b1c4]">Target Video Bitrate</span>
              <span className="font-mono-tabular text-white">{bitrateMbps} Mbps</span>
            </div>
            <input
              type="range"
              aria-label="Target Video Bitrate"
              disabled={isExporting}
              min={2}
              max={20}
              step={1}
              value={bitrateMbps}
              onChange={(e) => setBitrateMbps(Number(e.target.value))}
              className="w-full nle-slider"
            />
          </div>

          {/* Probed / Active Resolved Output Codec & Container Summary */}
          {activeFormat && (
            <div
              data-testid="export-resolved-format"
              className="rounded-lg border border-[#2a3142] bg-[#121620] p-2.5 space-y-1.5"
            >
              <div className="flex items-center justify-between text-[11px]">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[#d8dfee]">
                  <Cpu className="w-3.5 h-3.5 text-blue-400" />
                  <span>Resolved Output</span>
                </span>
                <span className="font-mono-tabular text-[10px] uppercase px-1.5 py-0.5 rounded bg-[#1d2434] text-blue-300 border border-blue-500/30">
                  .{activeFormat.fileExtension} · {activeFormat.muxerEngine}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-[10px] text-[#9ea8bd]">
                <div>
                  <span className="text-[#6f7a91]">Video: </span>
                  <span className="text-[#dce2f0] font-medium">{activeFormat.videoCodecLabel}</span>
                </div>
                <div>
                  <span className="text-[#6f7a91]">Audio: </span>
                  <span className="text-[#dce2f0] font-medium">{activeFormat.audioCodecLabel}</span>
                </div>
              </div>

              {activeFormat.fallbackOccurred && activeFormat.fallbackReason && (
                <div
                  role="status"
                  data-testid="export-fallback-banner"
                  className="mt-1.5 flex items-start gap-2 rounded-md border border-amber-500/35 bg-amber-500/10 p-2 text-[10px] leading-relaxed text-amber-200"
                >
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                  <span>{activeFormat.fallbackReason}</span>
                </div>
              )}
            </div>
          )}

          {/* Proxy Bypass Assurance */}
          <div className="flex items-start gap-2 rounded-lg border border-[#273245] bg-[#131924] p-2.5 text-[11px] text-[#9eb4d8]">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>
              Full-resolution source media is always bound on export
              {settings.useProxies ? ' (active editing proxies are bypassed automatically)' : ''}.
            </span>
          </div>

          {/* Live Progress Bar */}
          {progress && (
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[#d6dce8] truncate">{progress.message}</span>
                <span className="font-mono-tabular text-blue-400 shrink-0 ml-2">
                  {progress.percent}%
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-[#11141a] overflow-hidden border border-[#272d3b]">
                <div
                  style={{ width: `${progress.percent}%` }}
                  className={`h-full transition-[width] duration-150 ${
                    progress.phase === 'error'
                      ? 'bg-red-500'
                      : progress.phase === 'completed'
                      ? 'bg-emerald-500'
                      : 'bg-blue-500'
                  }`}
                />
              </div>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={handleCancel}
              className="px-4 py-2 rounded-lg border border-[#2f3545] bg-[#20242f] text-xs font-medium text-[#d4dae6] hover:bg-[#2a303f] transition-colors"
            >
              {isExporting ? 'Cancel Export' : 'Close'}
            </button>

            {downloadUrl ? (
              <a
                href={downloadUrl}
                download={safeFileName}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition-colors"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Download {safeFileName}</span>
              </a>
            ) : (
              <button
                type="button"
                disabled={isExporting}
                onClick={() => void handleStartExport()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-semibold text-white transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{isExporting ? 'Encoding...' : 'Render & Export'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
