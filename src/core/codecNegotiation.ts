/**
 * Pure zero-DOM WebCodecs & Container Negotiation Engine.
 * Portable 1:1 to native capability negotiation and unit-testable without a browser.
 *
 * Explicitly probes video/audio codec combinations and produces a transparent
 * `ResolvedExportPlan` so UI components always report the true output container,
 * codecs, MIME type, file extension, and any automatic fallback reason (e.g.,
 * MP4/AAC -> WebM/Opus on Firefox/Linux builds lacking proprietary AAC encoding).
 */

export type ExportContainer = 'mp4' | 'webm';

export type VideoCodecCandidate =
  | 'avc1.640028' // H.264 High Profile Level 4.0 (1080p/4K)
  | 'avc1.42001f' // H.264 Baseline Level 3.1 (universal fallback)
  | 'vp09.00.41.08' // VP9 Profile 0 Level 4.1 (1080p60)
  | 'vp09.00.10.08' // VP9 Profile 0 Level 1.0 (legacy fallback)
  | 'vp8'; // VP8

export type AudioCodecCandidate = 'mp4a.40.2' | 'opus';

export interface CodecSupportMatrix {
  video: Partial<Record<VideoCodecCandidate, boolean>>;
  audio: Partial<Record<AudioCodecCandidate, boolean>>;
  hasWebCodecsVideo: boolean;
  hasWebCodecsAudio: boolean;
}

export interface ResolvedExportPlan {
  requestedContainer: ExportContainer;
  resolvedContainer: ExportContainer;
  backend: 'webcodecs-worker' | 'mediarecorder-fallback';
  videoCodec: VideoCodecCandidate | 'mediarecorder';
  videoCodecLabel: string;
  audioCodec: AudioCodecCandidate | 'none';
  audioCodecLabel: string;
  muxerEngine: 'mp4-muxer' | 'webm-muxer' | 'mediarecorder';
  mimeType: string;
  fileExtension: 'mp4' | 'webm';
  fallbackOccurred: boolean;
  fallbackReason: string | null;
}

export const VIDEO_CODEC_PROBE_ORDER: Record<ExportContainer, VideoCodecCandidate[]> = {
  mp4: ['avc1.640028', 'avc1.42001f', 'vp09.00.41.08', 'vp09.00.10.08', 'vp8'],
  webm: ['vp09.00.41.08', 'vp09.00.10.08', 'vp8'],
};

export const AUDIO_CODEC_PROBE_ORDER: AudioCodecCandidate[] = ['mp4a.40.2', 'opus'];

export function formatVideoCodecLabel(codec: VideoCodecCandidate | 'mediarecorder'): string {
  if (codec === 'avc1.640028') return 'H.264 High (avc1.640028)';
  if (codec === 'avc1.42001f') return 'H.264 Baseline (avc1.42001f)';
  if (codec === 'vp09.00.41.08' || codec === 'vp09.00.10.08') return 'VP9 (vp09)';
  if (codec === 'vp8') return 'VP8';
  return 'MediaRecorder';
}

export function formatAudioCodecLabel(codec: AudioCodecCandidate | 'none'): string {
  if (codec === 'mp4a.40.2') return 'AAC (mp4a.40.2)';
  if (codec === 'opus') return 'Opus';
  return 'Muted / Video-Only';
}

/**
 * Deterministically resolve the best supported container + video/audio codec pair
 * given a probed browser `CodecSupportMatrix`.
 */
export function resolveExportPlan(
  requestedContainer: ExportContainer,
  support: CodecSupportMatrix,
  includeAudio = true
): ResolvedExportPlan | null {
  if (!support.hasWebCodecsVideo) {
    return null;
  }

  const pickAvc = (): VideoCodecCandidate | null => {
    if (support.video['avc1.640028']) return 'avc1.640028';
    if (support.video['avc1.42001f']) return 'avc1.42001f';
    return null;
  };

  const pickWebmVideo = (): VideoCodecCandidate | null => {
    if (support.video['vp09.00.41.08']) return 'vp09.00.41.08';
    if (support.video['vp09.00.10.08']) return 'vp09.00.10.08';
    if (support.video['vp8']) return 'vp8';
    return null;
  };

  const aacOk = includeAudio && support.hasWebCodecsAudio && Boolean(support.audio['mp4a.40.2']);
  const opusOk = includeAudio && support.hasWebCodecsAudio && Boolean(support.audio['opus']);

  if (requestedContainer === 'mp4') {
    const avc = pickAvc();
    const webmVid = pickWebmVideo();

    // Ideal path: MP4 (H.264 + AAC) or MP4 (H.264) when audio is intentionally muted
    if (avc && (aacOk || !includeAudio)) {
      const audioCodec: AudioCodecCandidate | 'none' = includeAudio ? 'mp4a.40.2' : 'none';
      return {
        requestedContainer,
        resolvedContainer: 'mp4',
        backend: 'webcodecs-worker',
        videoCodec: avc,
        videoCodecLabel: formatVideoCodecLabel(avc),
        audioCodec,
        audioCodecLabel: includeAudio ? formatAudioCodecLabel(audioCodec) : 'Muted (Timeline)',
        muxerEngine: 'mp4-muxer',
        mimeType: 'video/mp4',
        fileExtension: 'mp4',
        fallbackOccurred: false,
        fallbackReason: null,
      };
    }

    // Platform lacks AAC encoding (e.g., Firefox / Linux Chromium) but supports WebM + Opus:
    // Switch cleanly to WebM (VP9/VP8 + Opus) for universal audio playback instead of silent/unplayable MP4.
    if (avc && !aacOk && opusOk && webmVid) {
      return {
        requestedContainer,
        resolvedContainer: 'webm',
        backend: 'webcodecs-worker',
        videoCodec: webmVid,
        videoCodecLabel: formatVideoCodecLabel(webmVid),
        audioCodec: 'opus',
        audioCodecLabel: formatAudioCodecLabel('opus'),
        muxerEngine: 'webm-muxer',
        mimeType: 'video/webm',
        fileExtension: 'webm',
        fallbackOccurred: true,
        fallbackReason:
          'AAC audio encoding (mp4a.40.2) is unavailable in this browser; automatically switched to WebM (' +
          `${formatVideoCodecLabel(webmVid)} + Opus) so your audio mix exports cleanly.`,
      };
    }

    // Browser supports H.264 + Opus but not VP9/VP8: mux H.264 + Opus in MP4 with explicit warning
    if (avc && !aacOk && opusOk) {
      return {
        requestedContainer,
        resolvedContainer: 'mp4',
        backend: 'webcodecs-worker',
        videoCodec: avc,
        videoCodecLabel: formatVideoCodecLabel(avc),
        audioCodec: 'opus',
        audioCodecLabel: formatAudioCodecLabel('opus'),
        muxerEngine: 'mp4-muxer',
        mimeType: 'video/mp4',
        fileExtension: 'mp4',
        fallbackOccurred: true,
        fallbackReason:
          'AAC audio encoding is unavailable in this browser; muxing Opus audio inside MP4 instead.',
      };
    }

    // Browser supports H.264 video only (no WebCodecs AudioEncoder support)
    if (avc) {
      return {
        requestedContainer,
        resolvedContainer: 'mp4',
        backend: 'webcodecs-worker',
        videoCodec: avc,
        videoCodecLabel: formatVideoCodecLabel(avc),
        audioCodec: 'none',
        audioCodecLabel: 'Video-Only (AudioEncoder unavailable)',
        muxerEngine: 'mp4-muxer',
        mimeType: 'video/mp4',
        fileExtension: 'mp4',
        fallbackOccurred: true,
        fallbackReason:
          'WebCodecs AudioEncoder is unavailable for AAC/Opus in this browser; exporting video-only MP4.',
      };
    }

    // H.264 unavailable altogether -> fall back to WebM
    if (webmVid) {
      const audioCodec: AudioCodecCandidate | 'none' = opusOk ? 'opus' : 'none';
      return {
        requestedContainer,
        resolvedContainer: 'webm',
        backend: 'webcodecs-worker',
        videoCodec: webmVid,
        videoCodecLabel: formatVideoCodecLabel(webmVid),
        audioCodec,
        audioCodecLabel:
          audioCodec === 'opus'
            ? formatAudioCodecLabel('opus')
            : includeAudio
            ? 'Video-Only (AudioEncoder unavailable)'
            : 'Muted (Timeline)',
        muxerEngine: 'webm-muxer',
        mimeType: 'video/webm',
        fileExtension: 'webm',
        fallbackOccurred: true,
        fallbackReason:
          audioCodec === 'opus'
            ? `H.264 (avc1) video encoding is unavailable; switched to WebM (${formatVideoCodecLabel(webmVid)} + Opus).`
            : `H.264 (avc1) and audio encoding are unavailable; exporting video-only WebM (${formatVideoCodecLabel(webmVid)}).`,
      };
    }

    return null;
  }

  // Requested WebM container
  const webmVid = pickWebmVideo();
  if (webmVid) {
    const audioCodec: AudioCodecCandidate | 'none' = opusOk ? 'opus' : 'none';
    const audioMissing = includeAudio && audioCodec === 'none';
    return {
      requestedContainer,
      resolvedContainer: 'webm',
      backend: 'webcodecs-worker',
      videoCodec: webmVid,
      videoCodecLabel: formatVideoCodecLabel(webmVid),
      audioCodec,
      audioCodecLabel:
        audioCodec === 'opus'
          ? formatAudioCodecLabel('opus')
          : includeAudio
          ? 'Video-Only (Opus encoder unavailable)'
          : 'Muted (Timeline)',
      muxerEngine: 'webm-muxer',
      mimeType: 'video/webm',
      fileExtension: 'webm',
      fallbackOccurred: audioMissing,
      fallbackReason: audioMissing
        ? 'WebCodecs Opus audio encoding is unavailable in this browser; exporting video-only WebM.'
        : null,
    };
  }

  // Fallback if user requested WebM but only H.264 is available
  const avc = pickAvc();
  if (avc) {
    const audioCodec: AudioCodecCandidate | 'none' = aacOk ? 'mp4a.40.2' : opusOk ? 'opus' : 'none';
    return {
      requestedContainer,
      resolvedContainer: 'mp4',
      backend: 'webcodecs-worker',
      videoCodec: avc,
      videoCodecLabel: formatVideoCodecLabel(avc),
      audioCodec,
      audioCodecLabel:
        audioCodec !== 'none'
          ? formatAudioCodecLabel(audioCodec)
          : includeAudio
          ? 'Video-Only (AudioEncoder unavailable)'
          : 'Muted (Timeline)',
      muxerEngine: 'mp4-muxer',
      mimeType: 'video/mp4',
      fileExtension: 'mp4',
      fallbackOccurred: true,
      fallbackReason: `VP9/VP8 encoding is unavailable; switched to MP4 (${formatVideoCodecLabel(avc)}).`,
    };
  }

  return null;
}

/**
 * Build a transparent `ResolvedExportPlan` when falling back to `MediaRecorder`.
 */
export function resolveMediaRecorderFallbackPlan(
  requestedContainer: ExportContainer,
  chosenMimeType: string
): ResolvedExportPlan {
  const isMp4 = chosenMimeType.toLowerCase().includes('mp4');
  const resolvedContainer: ExportContainer = isMp4 ? 'mp4' : 'webm';
  const codecLabel = chosenMimeType.includes('vp9')
    ? 'VP9 (MediaRecorder)'
    : chosenMimeType.includes('vp8')
    ? 'VP8 (MediaRecorder)'
    : isMp4
    ? 'H.264 (MediaRecorder)'
    : 'WebM (MediaRecorder)';

  return {
    requestedContainer,
    resolvedContainer,
    backend: 'mediarecorder-fallback',
    videoCodec: 'mediarecorder',
    videoCodecLabel: codecLabel,
    audioCodec: 'none',
    audioCodecLabel: 'Video-Only (MediaRecorder capture)',
    muxerEngine: 'mediarecorder',
    mimeType: chosenMimeType || (isMp4 ? 'video/mp4' : 'video/webm'),
    fileExtension: resolvedContainer,
    fallbackOccurred: true,
    fallbackReason:
      requestedContainer !== resolvedContainer
        ? `WebCodecs unavailable; fell back to MediaRecorder ${resolvedContainer.toUpperCase()} capture.`
        : 'WebCodecs unavailable; fell back to MediaRecorder video capture.',
  };
}
