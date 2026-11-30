/**
 * Timeline frame evaluator: resolves all active Video tracks, transitions,
 * keyframed Pro transforms/colors, non-destructive Simple modifiers, and captions
 * into an ordered CompositorLayer[] list at any exact integer frame.
 */

import { BrowserCompositorLayer } from './gpuCompositor';
import {
  OtioClip,
  OtioTimeline,
  OtioTransition,
  computeEffectiveClipParams,
  getTimelineTracks,
  getTrackLayout,
} from '../core/otioSchema';
import { renderMediaFrameToCanvas } from './syntheticFootage';

export function buildCompositorLayersAtFrame(
  timeline: OtioTimeline,
  frame: number,
  options: { width: number; height: number; useProxy: boolean }
): BrowserCompositorLayer[] {
  const settings = timeline.metadata['cutcraft.settings'];
  const fps = settings.fps;
  const videoTracks = getTimelineTracks(timeline).filter((t) => t.kind === 'Video');
  const hasSolo = videoTracks.some((t) => t.metadata['cutcraft.track'].solo);

  // Reverse so V1 renders at bottom (zIndex 0) and V2..Vn composite cleanly above it
  const orderedTracks = [...videoTracks].reverse();
  const layers: BrowserCompositorLayer[] = [];

  for (let tIdx = 0; tIdx < orderedTracks.length; tIdx++) {
    const track = orderedTracks[tIdx];
    const hdr = track.metadata['cutcraft.track'];
    if (hdr.muted || !track.enabled) continue;
    if (hasSolo && !hdr.solo) continue;

    const layout = getTrackLayout(track, fps);

    // Check if an active Transition overlaps this frame
    const activeTransition = layout.find(
      (e) =>
        e.item.OTIO_SCHEMA === 'Transition.1' &&
        frame >= e.start.value &&
        frame < e.end.value
    );

    // Collect active clips at this frame
    const activeClipEntry = layout.find(
      (e) =>
        e.item.OTIO_SCHEMA === 'Clip.2' &&
        e.item.enabled &&
        frame >= e.start.value &&
        frame < e.end.value
    );

    if (activeClipEntry && activeClipEntry.item.OTIO_SCHEMA === 'Clip.2') {
      const clip = activeClipEntry.item;
      const localFrame = frame - activeClipEntry.start.value;
      const eff = computeEffectiveClipParams(clip, localFrame);

      let transitionAlpha = 1;
      if (activeTransition && activeTransition.item.OTIO_SCHEMA === 'Transition.1') {
        const tr = activeTransition.item as OtioTransition;
        const trSpan = Math.max(1, tr.in_offset.value + tr.out_offset.value);
        const progress = Math.max(
          0,
          Math.min(1, (frame - activeTransition.start.value) / trSpan)
        );
        // Outgoing clip fades down; incoming clip fades up
        if (activeClipEntry.index < activeTransition.index) {
          transitionAlpha = 1 - progress;
          // Also composite incoming clip underneath if available
          const nextClipEntry = layout.find(
            (e) => e.index > activeTransition.index && e.item.OTIO_SCHEMA === 'Clip.2'
          );
          if (nextClipEntry && nextClipEntry.item.OTIO_SCHEMA === 'Clip.2') {
            const incoming = nextClipEntry.item as OtioClip;
            const incEff = computeEffectiveClipParams(incoming, 0);
            const incSrcSec = incoming.source_range.start_time.value / fps;
            const incCanvas = renderMediaFrameToCanvas(
              incoming.media_reference,
              incSrcSec,
              options.width,
              options.height,
              options.useProxy
            );
            layers.push({
              clipId: incoming.id,
              zIndex: tIdx * 10,
              source: incCanvas,
              opacity: incEff.transform.opacity,
              positionX: incEff.transform.positionX,
              positionY: incEff.transform.positionY,
              scaleX: incEff.transform.scaleX,
              scaleY: incEff.transform.scaleY,
              rotationDeg: incEff.transform.rotation,
              exposure: incEff.color.exposure,
              contrast: incEff.color.contrast,
              saturation: incEff.color.saturation,
              temperature: incEff.color.temperature,
              glow: incEff.color.glow,
              transitionAlpha: progress,
            });
          }
        } else {
          transitionAlpha = progress;
        }
      }

      const textOverlay = clip.metadata['cutcraft.pro'].textOverlay;
      if (textOverlay) {
        const dummy = document.createElement('canvas');
        dummy.width = 4;
        dummy.height = 4;
        layers.push({
          clipId: clip.id,
          zIndex: tIdx * 10 + 5,
          source: dummy,
          opacity: eff.transform.opacity,
          positionX: eff.transform.positionX,
          positionY: eff.transform.positionY,
          scaleX: eff.transform.scaleX,
          scaleY: eff.transform.scaleY,
          rotationDeg: eff.transform.rotation,
          exposure: eff.color.exposure,
          contrast: eff.color.contrast,
          saturation: eff.color.saturation,
          temperature: eff.color.temperature,
          glow: eff.color.glow,
          transitionAlpha,
          textOverlay: {
            text: textOverlay.text,
            fontSize: textOverlay.fontSize,
            color: textOverlay.color,
            backgroundColor: textOverlay.backgroundColor,
            positionY: textOverlay.positionY,
          },
        });
      } else {
        const sourceFrame =
          clip.source_range.start_time.value + localFrame * eff.speed;
        const sourceSec = sourceFrame / fps;
        const frameCanvas = renderMediaFrameToCanvas(
          clip.media_reference,
          sourceSec,
          options.width,
          options.height,
          options.useProxy
        );
        layers.push({
          clipId: clip.id,
          zIndex: tIdx * 10 + 2,
          source: frameCanvas,
          opacity: eff.transform.opacity,
          positionX: eff.transform.positionX,
          positionY: eff.transform.positionY,
          scaleX: eff.transform.scaleX,
          scaleY: eff.transform.scaleY,
          rotationDeg: eff.transform.rotation,
          exposure: eff.color.exposure,
          contrast: eff.color.contrast,
          saturation: eff.color.saturation,
          temperature: eff.color.temperature,
          glow: eff.color.glow,
          transitionAlpha,
        });
      }
    }
  }

  return layers;
}
