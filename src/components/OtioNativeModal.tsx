import React, { useState } from 'react';
import { Captions, Code2, Cpu, Download, FileJson, Upload, X } from 'lucide-react';
import {
  OtioTimeline,
  TranscriptSegment,
  deserializeOTIO,
  serializeOTIO,
} from '../core/otioSchema';
import { parseSubtitles, serializeSRT, serializeVTT } from '../core/srt';

interface OtioNativeModalProps {
  timeline: OtioTimeline;
  storageBackend: 'opfs' | 'indexeddb';
  onImportTimeline: (tl: OtioTimeline) => void;
  onImportSrt: (segments: TranscriptSegment[]) => void;
  onClose: () => void;
}

const RUST_SCAFFOLD_SUMMARY = `native-antigravity/
├── Cargo.toml                     # Workspace manifest (edition 2021)
├── ARCHITECTURE.md                # wgpu + FFmpeg + WinUI/GTK4/SwiftUI/Compose guide
└── crates/
    ├── nle-core/
    │   ├── Cargo.toml             # serde + serde_json + thiserror
    │   └── src/
    │       ├── lib.rs             # Shared native kernel exports
    │       ├── rational_time.rs   # Exact i64/i128 RationalTime & TimeRange
    │       ├── otio_model.rs      # OpenTimelineIO 1:1 Serde structs
    │       └── command_stack.rs   # Deterministic Undo/Redo + Sync-Lock commands
    └── nle-render/
        ├── Cargo.toml             # bytemuck Pod 128-byte CompositorUniforms
        ├── shaders/compositor.wgsl# Shared 3D LUT + Lift/Gamma/Gain + Mask WGSL
        └── src/lib.rs             # Exact 1:1 uniform & 3D LUT texture uploader`;

export const OtioNativeModal: React.FC<OtioNativeModalProps> = ({
  timeline,
  storageBackend,
  onImportTimeline,
  onImportSrt,
  onClose,
}) => {
  const [tab, setTab] = useState<'otio' | 'srt' | 'native'>('otio');
  const [subFormat, setSubFormat] = useState<'srt' | 'vtt'>('srt');
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);

  const otioJson = serializeOTIO(timeline);
  const fps = timeline.metadata['cutcraft.settings'].fps;
  const srtText = serializeSRT(timeline.metadata['cutcraft.transcript']);
  const vttText = serializeVTT(timeline.metadata['cutcraft.transcript']);

  const handleDownloadOtio = () => {
    const blob = new Blob([otioJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${timeline.name.replace(/[^a-zA-Z0-9_-]/g, '_')}.otio`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownloadSubtitles = (format: 'srt' | 'vtt') => {
    const content =
      format === 'vtt'
        ? vttText
        : srtText || '1\n00:00:00,000 --> 00:00:03,000\nNo captions yet.\n';
    const blob = new Blob([content], {
      type: format === 'vtt' ? 'text/vtt;charset=utf-8' : 'text/plain;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${timeline.name.replace(/[^a-zA-Z0-9_-]/g, '_')}.${format}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setImportError(null);
    setImportSuccess(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = deserializeOTIO(text);
      onImportTimeline(parsed);
      setImportSuccess(`Loaded "${parsed.name}" from ${file.name}.`);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Invalid .otio JSON file.');
    }
  };

  const handleSubtitleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setImportError(null);
    setImportSuccess(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const segments = parseSubtitles(text, fps);
      if (segments.length === 0) {
        setImportError('No valid subtitle cues found in the selected .srt or .vtt file.');
        return;
      }
      onImportSrt(segments);
      setImportSuccess(`Imported ${segments.length} synced subtitle cues from ${file.name}.`);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to parse subtitle file.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="otio-modal-title"
        className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-xl border border-[#2e3444] bg-[#161920] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#252b38]">
          <div className="flex items-center gap-2">
            <FileJson className="w-4 h-4 text-blue-400" />
            <h2 id="otio-modal-title" className="text-sm font-semibold text-white">
              OpenTimelineIO, Subtitles (.srt / .vtt) &amp; Native Handoff
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close OTIO and Native dialog"
            className="rounded-md p-1 text-[#8f99ad] hover:bg-[#252b38] hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-1 px-5 pt-3 border-b border-[#232836]">
          <button
            type="button"
            onClick={() => setTab('otio')}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
              tab === 'otio'
                ? 'border-blue-500 text-white'
                : 'border-transparent text-[#8e98ad] hover:text-white'
            }`}
          >
            OpenTimelineIO (.otio)
          </button>
          <button
            type="button"
            onClick={() => setTab('srt')}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors inline-flex items-center gap-1.5 ${
              tab === 'srt'
                ? 'border-blue-500 text-white'
                : 'border-transparent text-[#8e98ad] hover:text-white'
            }`}
          >
            <Captions className="w-3.5 h-3.5" />
            <span>Subtitles (.srt / .vtt)</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('native')}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
              tab === 'native'
                ? 'border-blue-500 text-white'
                : 'border-transparent text-[#8e98ad] hover:text-white'
            }`}
          >
            Rust + wgpu Native Handoff
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {tab === 'otio' ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-[#9ba4b8]">
                  Canonical Storage: <span className="text-white font-medium uppercase">{storageBackend}</span> · Schema <span className="font-mono-tabular text-blue-300">Timeline.1</span>
                </div>
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#32394a] bg-[#212633] hover:bg-[#2b3142] text-xs font-medium text-[#e0e4ee] cursor-pointer transition-colors">
                    <Upload className="w-3.5 h-3.5 text-blue-400" />
                    <span>Import .otio</span>
                    <input
                      type="file"
                      accept=".otio,.json,application/json"
                      onChange={handleFileUpload}
                      className="hidden"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={handleDownloadOtio}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export .otio</span>
                  </button>
                </div>
              </div>

              {importError && (
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                  {importError}
                </div>
              )}
              {importSuccess && (
                <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                  {importSuccess}
                </div>
              )}

              <pre className="rounded-lg border border-[#262c3a] bg-[#0e1016] p-3 text-[11px] font-mono-tabular text-[#b8c4db] overflow-auto max-h-[340px]">
                {otioJson.slice(0, 6500)}
                {otioJson.length > 6500 ? '\n... (truncated preview — export .otio for complete JSON)' : ''}
              </pre>
            </>
          ) : tab === 'srt' ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="inline-flex rounded-md border border-[#2e3546] bg-[#101319] p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setSubFormat('srt')}
                      className={`px-2 py-0.5 rounded font-medium ${
                        subFormat === 'srt' ? 'bg-blue-600 text-white' : 'text-[#8e98ad] hover:text-white'
                      }`}
                    >
                      .SRT
                    </button>
                    <button
                      type="button"
                      onClick={() => setSubFormat('vtt')}
                      className={`px-2 py-0.5 rounded font-medium ${
                        subFormat === 'vtt' ? 'bg-blue-600 text-white' : 'text-[#8e98ad] hover:text-white'
                      }`}
                    >
                      .VTT (WebVTT)
                    </button>
                  </div>
                  <span className="text-xs text-[#9ba4b8]">
                    Synced at <span className="font-mono-tabular text-blue-300">{fps} fps</span> ·{' '}
                    {timeline.metadata['cutcraft.transcript'].length} cues
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#32394a] bg-[#212633] hover:bg-[#2b3142] text-xs font-medium text-[#e0e4ee] cursor-pointer transition-colors">
                    <Upload className="w-3.5 h-3.5 text-blue-400" />
                    <span>Import .srt / .vtt</span>
                    <input
                      type="file"
                      accept=".srt,.vtt,text/vtt,text/plain"
                      onChange={handleSubtitleUpload}
                      className="hidden"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => handleDownloadSubtitles('srt')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#252b38] hover:bg-[#31394a] text-xs font-medium text-[#e0e5f2] transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>.srt</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownloadSubtitles('vtt')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>.vtt</span>
                  </button>
                </div>
              </div>

              {importError && (
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                  {importError}
                </div>
              )}
              {importSuccess && (
                <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                  {importSuccess}
                </div>
              )}

              <pre className="rounded-lg border border-[#262c3a] bg-[#0e1016] p-3 text-[11px] font-mono-tabular text-[#b8c4db] overflow-auto max-h-[340px]">
                {(subFormat === 'vtt' ? vttText : srtText) ||
                  'No captions on timeline yet. Use Auto-Captions or Import .srt / .vtt to add subtitles.'}
              </pre>
            </>
          ) : (
            <div className="space-y-4">
              <div className="flex items-start gap-2.5 rounded-lg border border-[#283247] bg-[#121722] p-3.5 text-xs text-[#c8d2e6]">
                <Cpu className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold text-white mb-1">
                    True Native Rust + wgpu + Shared WGSL Shaders (Zero Browser Wrapper)
                  </div>
                  <p className="text-[#9aa6be] leading-relaxed">
                    The <code className="text-blue-300">/native-antigravity</code> workspace contains the direct Rust port of
                    <code className="text-blue-300"> nle-core</code> plus <code className="text-blue-300">nle-render</code> sharing the exact 128-byte uniform layout and <code className="text-blue-300">compositor.wgsl</code> 3D LUT, Lift/Gamma/Gain &amp; Mask shader.
                  </p>
                </div>
              </div>

              <div>
                <div className="flex items-center gap-1.5 text-xs font-semibold text-white mb-1.5">
                  <Code2 className="w-3.5 h-3.5 text-blue-400" />
                  <span>Generated Scaffold Tree</span>
                </div>
                <pre className="rounded-lg border border-[#262c3a] bg-[#0e1016] p-3 text-[11px] font-mono-tabular text-[#b8c4db] overflow-x-auto">
                  {RUST_SCAFFOLD_SUMMARY}
                </pre>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <div className="rounded-lg border border-[#262c3a] bg-[#1a1e27] p-3">
                  <div className="font-semibold text-white mb-1">GPU &amp; Media Pipeline</div>
                  <p className="text-[#9ca6ba] leading-relaxed">
                    <code>wgpu</code> (DX12 / Vulkan / Metal) reusing <code>nle-render/shaders/compositor.wgsl</code>, paired with <code>ffmpeg-next</code> hardware decode and <code>cpal</code> audio clock.
                  </p>
                </div>
                <div className="rounded-lg border border-[#262c3a] bg-[#1a1e27] p-3">
                  <div className="font-semibold text-white mb-1">Native UI Toolkits</div>
                  <p className="text-[#9ca6ba] leading-relaxed">
                    Windows WinUI 3 / Slint, Linux GTK4 / Iced, macOS &amp; iOS SwiftUI (UniFFI + CAMetalLayer), and Android Jetpack Compose (UniFFI + ANativeWindow).
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
