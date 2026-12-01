/**
 * Timeline frame evaluator: resolves all active Video tracks, Adjustment Layers,
 * 12 rich Transitions, keyframed Pro transforms/colors, composable Preset Stacks,
 * non-destructive Simple modifiers, and kinetic captions into ordered CompositorLayer[]
 * at any exact integer frame.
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
import { PresetStackItem } from '../core/presetRegistry';
import { mapTimelineFrameToSourceFrame } from '../core/speedRamp';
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

  // First pass: collect active Adjustment Layer preset stacks from upper tracks so
  // underlying tracks inherit stacked grades, LUTs, grain, vignette, and motion cleanly.
  const activeAdjustmentStacksByTrackIdx: PresetStackItem[][] = orderedTracks.map(() => []);
  const trackAdjustmentLists: PresetStackItem[][] = orderedTracks.map((track) => {
    const hdr = track.metadata['cutcraft.track'];
    if (hdr.muted || !track.enabled) return [];
    if (hasSolo && !hdr.solo) return [];
    const layout = getTrackLayout(track, fps);
    const activeAdj = layout.find(
      (e) =>
        e.item.OTIO_SCHEMA === 'Clip.2' &&
        e.item.enabled &&
        Boolean(e.item.metadata['ntkcutstudio.isAdjustmentLayer']) &&
        frame >= e.start.value &&
        frame < e.end.value
    );
    if (activeAdj && activeAdj.item.OTIO_SCHEMA === 'Clip.2') {
      return activeAdj.item.metadata['ntkcutstudio.presetStack'] || [];
    }
    return [];
  });

  for (let i = 0; i < orderedTracks.length; i++) {
    const above: PresetStackItem[] = [];
    for (let upper = i + 1; upper < orderedTracks.length; upper++) {
      if (trackAdjustmentLists[upper].length > 0) {
        above.push(...trackAdjustmentLists[upper]);
      }
    }
    activeAdjustmentStacksByTrackIdx[i] = above;
  }

  const layers: BrowserCompositorLayer[] = [];

  for (let tIdx = 0; tIdx < orderedTracks.length; tIdx++) {
    const track = orderedTracks[tIdx];
    const hdr = track.metadata['cutcraft.track'];
    if (hdr.muted || !track.enabled) continue;
    if (hasSolo && !hdr.solo) continue;

    const layout = getTrackLayout(track, fps);
    const adjustmentStack = activeAdjustmentStacksByTrackIdx[tIdx];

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

      // Adjustment layers modify tracks below; they do not draw an opaque rectangle themselves
      if (clip.metadata['ntkcutstudio.isAdjustmentLayer']) {
        continue;
      }

      const localFrame = frame - activeClipEntry.start.value;
      const eff = computeEffectiveClipParams(clip, localFrame, adjustmentStack);

      let transitionAlpha = 1;
      let transitionType: OtioTransition['transition_type'] | undefined;
      let transitionProgress: number | undefined;
      let isIncomingTransition = false;

      if (activeTransition && activeTransition.item.OTIO_SCHEMA === 'Transition.1') {
        const tr = activeTransition.item as OtioTransition;
        const trSpan = Math.max(1, tr.in_offset.value + tr.out_offset.value);
        const progress = Math.max(
          0,
          Math.min(1, (frame - activeTransition.start.value) / trSpan)
        );
        transitionType = tr.transition_type;
        transitionProgress = progress;

        if (activeClipEntry.index < activeTransition.index) {
          // Outgoing clip (first half of transition)
          transitionAlpha = 1 - progress;
          isIncomingTransition = false;

          // Composite incoming clip simultaneously so wipes, pushes, zooms & dissolves blend smoothly
          const nextClipEntry = layout.find(
            (e) => e.index > activeTransition.index && e.item.OTIO_SCHEMA === 'Clip.2'
          );
          if (nextClipEntry && nextClipEntry.item.OTIO_SCHEMA === 'Clip.2') {
            const incoming = nextClipEntry.item as OtioClip;
            const incLocal = Math.max(0, Math.round(progress * trSpan));
            const incEff = computeEffectiveClipParams(incoming, incLocal, adjustmentStack);
            const incSrcSec = (incoming.source_range.start_time.value + incLocal * incEff.speed) / fps;
            const incCanvas = renderMediaFrameToCanvas(
              incoming.media_reference,
              incSrcSec,
              options.width,
              options.height,
              options.useProxy
            );
            const incSlide = incoming.metadata['ntkcutstudio.slideshow'];
            layers.push({
              clipId: incoming.id,
              zIndex: tIdx * 10 + 1,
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
              tint: incEff.color.tint,
              glow: incEff.color.glow,
              lift: incEff.color.lift,
              gamma: incEff.color.gamma,
              gain: incEff.color.gain,
              mask: incEff.mask,
              localFrame: incLocal,
              vignette: incEff.presetFx.vignette,
              grain: incEff.presetFx.grain,
              sharpen: incEff.presetFx.sharpen,
              rgbSplit: incEff.presetFx.rgbSplit,
              motionBlur: incEff.presetFx.motionBlur,
              tintOverlay: incEff.presetFx.tintOverlay,
              activeLut: incEff.presetFx.activeLut,
              transitionAlpha: progress,
              transitionType: tr.transition_type,
              transitionProgress: progress,
              isIncomingTransition: true,
              framingMode: incSlide?.framingMode,
              watermarkRemovals: incEff.watermarkRemovals,
            });
          }
        } else {
          // Incoming clip (second half of transition)
          transitionAlpha = progress;
          isIncomingTransition = true;

          // Also composite outgoing clip tail underneath for seamless transition completion
          const prevClipEntries = layout.filter(
            (e) => e.index < activeTransition.index && e.item.OTIO_SCHEMA === 'Clip.2'
          );
          const prevClipEntry = prevClipEntries[prevClipEntries.length - 1];
          if (prevClipEntry && prevClipEntry.item.OTIO_SCHEMA === 'Clip.2') {
            const outgoing = prevClipEntry.item as OtioClip;
            const outLocal = Math.max(0, outgoing.source_range.duration.value - 1);
            const outEff = computeEffectiveClipParams(outgoing, outLocal, adjustmentStack);
            const outSrcSec = (outgoing.source_range.start_time.value + outLocal * outEff.speed) / fps;
            const outCanvas = renderMediaFrameToCanvas(
              outgoing.media_reference,
              outSrcSec,
              options.width,
              options.height,
              options.useProxy
            );
            const outSlide = outgoing.metadata['ntkcutstudio.slideshow'];
            layers.push({
              clipId: `${outgoing.id}-tail`,
              zIndex: tIdx * 10,
              source: outCanvas,
              opacity: outEff.transform.opacity,
              positionX: outEff.transform.positionX,
              positionY: outEff.transform.positionY,
              scaleX: outEff.transform.scaleX,
              scaleY: outEff.transform.scaleY,
              rotationDeg: outEff.transform.rotation,
              exposure: outEff.color.exposure,
              contrast: outEff.color.contrast,
              saturation: outEff.color.saturation,
              temperature: outEff.color.temperature,
              glow: outEff.color.glow,
              vignette: outEff.presetFx.vignette,
              grain: outEff.presetFx.grain,
              sharpen: outEff.presetFx.sharpen,
              rgbSplit: outEff.presetFx.rgbSplit,
              motionBlur: outEff.presetFx.motionBlur,
              tintOverlay: outEff.presetFx.tintOverlay,
              activeLut: outEff.presetFx.activeLut,
              transitionAlpha: 1 - progress,
              transitionType: tr.transition_type,
              transitionProgress: progress,
              isIncomingTransition: false,
              framingMode: outSlide?.framingMode,
              watermarkRemovals: outEff.watermarkRemovals,
            });
          }
        }
      }

      const textOverlay = clip.metadata['cutcraft.pro'].textOverlay;
      if (textOverlay) {
        const dummy = document.createElement('canvas');
        dummy.width = 4;
        dummy.height = 4;
        const tOverride = eff.presetFx.textOverride;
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
            fontSize: tOverride?.fontSize ?? textOverlay.fontSize,
            color: tOverride?.color ?? textOverlay.color,
            backgroundColor: tOverride?.backgroundColor ?? textOverlay.backgroundColor,
            positionY: tOverride?.positionY ?? textOverlay.positionY,
            animation: eff.presetFx.textAnimation ?? 'none',
            localFrame,
          },
        });
      } else {
        const mappedOffset = mapTimelineFrameToSourceFrame(
          localFrame,
          clip.source_range.duration.value,
          eff.speed,
          eff.speedRamp
        );
        const sourceFrame = clip.source_range.start_time.value + mappedOffset;
        const sourceSec = sourceFrame / fps;
        const frameCanvas = renderMediaFrameToCanvas(
          clip.media_reference,
          sourceSec,
          options.width,
          options.height,
          options.useProxy
        );
        const slideMeta = clip.metadata['ntkcutstudio.slideshow'];
        const collageSources =
          slideMeta &&
          slideMeta.collageLayout !== 'single' &&
          slideMeta.collageMedia &&
          slideMeta.collageMedia.length > 0
            ? [
                frameCanvas,
                ...slideMeta.collageMedia.map((m) =>
                  renderMediaFrameToCanvas(m, sourceSec, options.width, options.height, options.useProxy)
                ),
              ]
            : undefined;

        layers.push({
          clipId: clip.id,
          zIndex: tIdx * 10 + (isIncomingTransition ? 3 : 2),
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
          tint: eff.color.tint,
          glow: eff.color.glow,
          lift: eff.color.lift,
          gamma: eff.color.gamma,
          gain: eff.color.gain,
          mask: eff.mask,
          localFrame,
          vignette: eff.presetFx.vignette,
          grain: eff.presetFx.grain,
          sharpen: eff.presetFx.sharpen,
          rgbSplit: eff.presetFx.rgbSplit,
          motionBlur: eff.presetFx.motionBlur,
          tintOverlay: eff.presetFx.tintOverlay,
          activeLut: eff.presetFx.activeLut,
          transitionAlpha,
          transitionType,
          transitionProgress,
          isIncomingTransition,
          framingMode: slideMeta?.framingMode,
          collageLayout: slideMeta?.collageLayout,
          collageSources,
          watermarkRemovals: eff.watermarkRemovals,
        });
      }
    }
  }

  return layers;
}
