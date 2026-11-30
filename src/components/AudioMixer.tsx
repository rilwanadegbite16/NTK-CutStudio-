import React from 'react';
import { OtioTimeline, TrackHeaderState, getTimelineTracks } from '../core/otioSchema';
import { audioEngine } from '../engine/audioEngine';

interface AudioMixerProps {
  timeline: OtioTimeline;
  playheadFrame: number;
  onUpdateTrack: (trackId: string, patch: Partial<TrackHeaderState>) => void;
  onUpdateMaster: (patch: { masterVolume?: number; masterMuted?: boolean }) => void;
}

const MeterBar: React.FC<{ level: number }> = ({ level }) => {
  const pct = Math.max(2, Math.min(100, Math.round(level * 100)));
  return (
    <div className="w-1.5 h-24 rounded-sm bg-[#0f1117] border border-[#242935] overflow-hidden flex flex-col justify-end">
      <div
        style={{ height: `${pct}%` }}
        className="w-full bg-gradient-to-t from-emerald-500 via-lime-400 to-amber-400 transition-[height] duration-75"
      />
    </div>
  );
};

/**
 * Pro Mode Multi-Channel Audio Mixer matching reference 2 bottom-right:
 * Channel strips with Pan knob, Mute/Solo switches, dB Fader, and stereo VU peak meters.
 */
export const AudioMixer: React.FC<AudioMixerProps> = ({
  timeline,
  playheadFrame,
  onUpdateTrack,
  onUpdateMaster,
}) => {
  const settings = timeline.metadata['cutcraft.settings'];
  const tracks = getTimelineTracks(timeline);
  // Display V1_Master + audio tracks + Main Out
  const mixerTracks = [
    ...tracks.filter((t) => t.metadata['cutcraft.track'].code === 'V1'),
    ...tracks.filter((t) => t.kind === 'Audio'),
  ];

  const masterMeters = audioEngine.getMasterMeters(playheadFrame, timeline);

  return (
    <div className="flex flex-col h-full bg-[#151820] border-l border-[#272c38] select-none overflow-hidden">
      <div className="px-2.5 py-1.5 border-b border-[#252a36] bg-[#1a1e27] flex items-center justify-between">
        <span className="text-[11px] font-semibold text-[#d2d7e3]">Multi-Channel Audio Mixer</span>
        <span className="text-[10px] font-mono-tabular text-[#7a8499]">48kHz</span>
      </div>

      <div className="flex-1 flex items-stretch gap-1 px-1.5 py-2 overflow-x-auto min-h-0">
        {mixerTracks.map((track) => {
          const hdr = track.metadata['cutcraft.track'];
          const meters = audioEngine.getTrackMeters(track.id, playheadFrame, timeline);
          const shortLabel =
            hdr.code === 'V1'
              ? 'V1_Master'
              : hdr.code === 'A1'
              ? 'A1_Mic'
              : hdr.code === 'A2'
              ? 'A2_SFX'
              : hdr.code;
          const dbText =
            hdr.volume <= 0.01 ? '-∞' : `${(20 * Math.log10(hdr.volume)).toFixed(0)}dB`;

          return (
            <div
              key={track.id}
              className="flex flex-col items-center justify-between flex-1 min-w-[54px] max-w-[74px] rounded bg-[#1b1f29] border border-[#262c3a] py-1.5 px-1"
            >
              <span className="text-[9px] font-medium text-[#c5cbd8] truncate w-full text-center">
                {shortLabel}
              </span>

              {/* Pan Rotary Indicator + Reset Click */}
              <button
                type="button"
                title={`Pan: ${Math.round(hdr.pan * 100)}% (click to cycle L/C/R)`}
                aria-label={`Pan ${shortLabel}`}
                onClick={() => {
                  const nextPan = hdr.pan === 0 ? -0.5 : hdr.pan < 0 ? 0.5 : 0;
                  onUpdateTrack(track.id, { pan: nextPan });
                }}
                className="relative w-7 h-7 rounded-full bg-[#12151c] border border-[#3a4256] flex items-center justify-center my-1 hover:border-blue-400"
              >
                <div
                  style={{ transform: `rotate(${hdr.pan * 120}deg)` }}
                  className="w-0.5 h-3 bg-blue-400 rounded-full origin-bottom -translate-y-1"
                />
              </button>

              {/* M / S toggles */}
              <div className="flex items-center gap-1 mb-1">
                <button
                  type="button"
                  aria-label={`Mute ${shortLabel}`}
                  onClick={() => onUpdateTrack(track.id, { muted: !hdr.muted })}
                  className={`px-1.5 py-0.5 rounded text-[9px] font-semibold transition-colors ${
                    hdr.muted
                      ? 'bg-red-500/80 text-white'
                      : 'bg-[#262b38] text-[#98a2b8] hover:text-white'
                  }`}
                >
                  M
                </button>
                <button
                  type="button"
                  aria-label={`Solo ${shortLabel}`}
                  onClick={() => onUpdateTrack(track.id, { solo: !hdr.solo })}
                  className={`px-1.5 py-0.5 rounded text-[9px] font-semibold transition-colors ${
                    hdr.solo
                      ? 'bg-amber-500 text-[#13151a]'
                      : 'bg-[#262b38] text-[#98a2b8] hover:text-white'
                  }`}
                >
                  S
                </button>
              </div>

              {/* Fader + Dual Stereo Peak Meter */}
              <div className="flex items-center justify-center gap-1.5 flex-1 min-h-0 my-0.5">
                <input
                  type="range"
                  aria-label={`${shortLabel} volume fader`}
                  min={0}
                  max={1.5}
                  step={0.02}
                  value={hdr.volume}
                  onChange={(e) => onUpdateTrack(track.id, { volume: parseFloat(e.target.value) })}
                  className="mixer-fader h-24 w-4 accent-blue-500"
                />
                <div className="flex items-end gap-0.5">
                  <MeterBar level={hdr.muted ? 0 : meters.leftPeak} />
                  <MeterBar level={hdr.muted ? 0 : meters.rightPeak} />
                </div>
              </div>

              <span className="text-[9px] font-mono-tabular text-[#8a94a8]">{dbText}</span>
            </div>
          );
        })}

        {/* Master Out Strip */}
        <div className="flex flex-col items-center justify-between flex-1 min-w-[58px] max-w-[76px] rounded bg-[#1d222e] border border-[#344058] py-1.5 px-1">
          <span className="text-[9px] font-semibold text-blue-300 truncate w-full text-center">
            Main Out
          </span>

          <div className="my-1 text-[9px] font-mono-tabular text-[#8e99ad]">
            {masterMeters.leftDb > -59 ? `${masterMeters.leftDb.toFixed(0)}dB` : '-∞'}
          </div>

          <button
            type="button"
            aria-label="Mute Master Output"
            onClick={() => onUpdateMaster({ masterMuted: !settings.masterMuted })}
            className={`px-2 py-0.5 rounded text-[9px] font-semibold mb-1 transition-colors ${
              settings.masterMuted
                ? 'bg-red-500 text-white'
                : 'bg-[#262d3d] text-[#9da7be] hover:text-white'
            }`}
          >
            {settings.masterMuted ? 'MUTED' : 'M'}
          </button>

          <div className="flex items-center justify-center gap-1.5 flex-1 min-h-0 my-0.5">
            <input
              type="range"
              aria-label="Master volume fader"
              min={0}
              max={1.5}
              step={0.02}
              value={settings.masterVolume}
              onChange={(e) => onUpdateMaster({ masterVolume: parseFloat(e.target.value) })}
              className="mixer-fader h-24 w-4 accent-blue-400"
            />
            <div className="flex items-end gap-0.5">
              <MeterBar level={settings.masterMuted ? 0 : masterMeters.leftPeak} />
              <MeterBar level={settings.masterMuted ? 0 : masterMeters.rightPeak} />
            </div>
          </div>

          <span className="text-[9px] font-mono-tabular text-blue-200">
            {Math.round(settings.masterVolume * 100)}%
          </span>
        </div>
      </div>
    </div>
  );
};
